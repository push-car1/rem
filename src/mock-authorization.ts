import { randomUUID, type KeyObject } from "node:crypto";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { directory } from "./paths.ts";
import { atomic, openState } from "./state.ts";
import { subscriptionPolicy } from "./subscription.ts";
import {
  challenge,
  checkClient,
  exchangeMock,
  refreshForm,
  type Credentials,
  type MockEndpoint,
} from "./mock-oauth.ts";

type Status = "AUTHORIZED" | "PLAN_DISABLED" | "REAUTHORIZE" | "UNCERTAIN";
type Registration = {
  client: string;
  subject: string;
  revision: string;
  status: Status;
  tokens: string | null;
};

// Explicit, private fixture root only. No lookup of user homes, environment
// credentials, Tirion accounts, or REM's production database.
function fixtureStore(root: string) {
  const dir = directory(join(directory(root, true), "mock-oauth"), true);
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    const file = lstatSync(join(dir, "controller.sqlite" + suffix), {
      throwIfNoEntry: false,
    });
    if (file && (file.mode & 0o777) !== 0o600)
      throw new Error("Private mock credentials required");
  }
  const db = openState(dir);
  try {
    db.exec(`PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS installation(id INTEGER PRIMARY KEY CHECK(id=1), host TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS registrations(
        client TEXT PRIMARY KEY, subject TEXT NOT NULL, revision TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('AUTHORIZED','PLAN_DISABLED','REAUTHORIZE','UNCERTAIN')),
        tokens TEXT, CHECK((status IN ('AUTHORIZED','UNCERTAIN'))=(tokens IS NOT NULL))
      ) STRICT`);
    db.prepare("INSERT OR IGNORE INTO installation VALUES(1,?)").run(
      `urn:uuid:${randomUUID()}`,
    );
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function credentials(row: Registration) {
  try {
    const saved: Credentials = JSON.parse(row.tokens!);
    if (saved.subject === row.subject && Number.isSafeInteger(saved.expires))
      return saved;
  } catch {
    /* Never echo serialized credentials. */
  }
  throw new Error("Invalid stored mock authorization");
}

function report(client: string, status: Status | "EXPIRED") {
  return {
    mode: "SYNTHETIC",
    client,
    status,
    inference: subscriptionPolicy.inference,
  } as const;
}

// There is deliberately no HTTP implementation, token getter or inference grant.
export function mockAuthorization(
  root: string,
  key: KeyObject,
  endpoint: MockEndpoint,
) {
  const db = fixtureStore(root);
  const host = String(db.prepare("SELECT host FROM installation").get()!.host);
  function registration(client: string) {
    checkClient(client);
    const row = db
      .prepare("SELECT * FROM registrations WHERE client=?")
      .get(client) as Registration | undefined;
    if (!row) throw new Error("Unknown mock registration");
    return row;
  }
  function save(
    client: string,
    result: Awaited<ReturnType<typeof exchangeMock>>,
    previous?: Registration,
  ) {
    const { status } = result;
    const subject = result.subject ?? previous?.subject;
    if (!subject || (previous && previous.subject !== subject))
      throw new Error("Mock authorization refused");
    const tokens =
      status === "AUTHORIZED" ? JSON.stringify(result.credentials) : null;
    // Compare-and-swap: a stale callback cannot overwrite a newer grant.
    const revision = randomUUID();
    const saved = previous
      ? db
          .prepare(
            `UPDATE registrations SET revision=?,status=?,tokens=?
          WHERE client=? AND subject=? AND revision=?`,
          )
          .run(revision, status, tokens, client, subject, previous.revision)
      : db
          .prepare(
            "INSERT INTO registrations VALUES(?,?,?,?,?) ON CONFLICT(client) DO NOTHING",
          )
          .run(client, subject, revision, status, tokens);
    if (saved.changes !== 1) throw new Error("Stale mock authorization");
    return report(client, status);
  }
  return {
    close: () => db.close(),
    status(client: string) {
      const row = registration(client);
      const expired =
        row.status === "AUTHORIZED" && credentials(row).expires <= Date.now();
      return report(client, expired ? "EXPIRED" : row.status);
    },
    begin(port: number, selected?: string) {
      const previous =
        selected === undefined ? undefined : registration(selected);
      const pending = challenge(host, port, selected);
      return {
        params: pending.params,
        async complete(callback: string) {
          const { client, nonce, form } = pending.consume(callback);
          const result = await exchangeMock(endpoint, form, key, nonce);
          if (result.status === "REAUTHORIZE")
            throw new Error("Mock authorization refused");
          return save(client, result, previous);
        },
      };
    },
    async refresh(client: string) {
      // Commit the claim before the exchange. Other connections cannot reuse a
      // rotating token. Quarantine it on ambiguity rather than erasing the
      // registration on a transient failure. Only a fresh sign-in can recover it.
      const claim = atomic(db, () => {
        const row = registration(client);
        if (row.status !== "AUTHORIZED")
          throw new Error("Mock sign-in required");
        const saved = credentials(row);
        if (saved.expires > Date.now()) return;
        const revision = randomUUID();
        db.prepare(
          "UPDATE registrations SET status='UNCERTAIN',revision=? WHERE client=?",
        ).run(revision, client);
        return { saved, previous: { ...row, revision } };
      });
      if (!claim) return report(client, "AUTHORIZED");
      const { saved, previous } = claim;
      const result = await exchangeMock(
        endpoint,
        refreshForm(client, saved.refresh),
        key,
        saved.nonce,
        saved,
      );
      return save(client, result, previous);
    },
  };
}
