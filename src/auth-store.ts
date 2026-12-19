import { spawnSync } from "node:child_process";
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { lstatSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { directory } from "./paths.ts";
import { atomic, openState } from "./state.ts";
import { openAIProfile, type Credentials } from "./oauth.ts";
import { AuthFailure } from "./auth-error.ts";

// Only the installation key goes to the desktop Secret Service. No key, grant
// or token in argv, logs, settings, REM state, or worker environments.
function secret(host: string, input?: string) {
  const operation = input
    ? ["store", "--label=REM ChatGPT authorization"]
    : ["lookup"];
  const result = spawnSync(
    "/usr/bin/secret-tool",
    [...operation, "application", "rem-chatgpt", "installation", host],
    {
      input: input ?? "",
      encoding: "utf8",
      cwd: "/",
      timeout: 30000,
      killSignal: "SIGKILL",
      maxBuffer: 4096,
      env: {
        PATH: "/usr/bin:/bin",
        HOME: userInfo().homedir,
        XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
        DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
      },
    },
  );
  if (result.error || result.status !== 0 || result.signal)
    throw new Error("Secret Service unavailable");
  return result.stdout.replace(/\n$/, "");
}

function accountDB(readOnly: boolean) {
  const home = directory(userInfo().homedir);
  const stat = lstatSync(home);
  if (stat.uid !== process.getuid?.() || stat.mode & 0o022)
    throw new Error("Unsafe account home");
  const dir = directory(join(home, ".rem-chatgpt"), !readOnly);
  const owner = lstatSync(dir);
  if (owner.uid !== process.getuid?.() || (owner.mode & 0o077) !== 0)
    throw new Error("Unsafe account directory");
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    const entry = lstatSync(join(dir, "controller.sqlite" + suffix), {
      throwIfNoEntry: false,
    });
    if (
      entry &&
      (!entry.isFile() ||
        entry.nlink !== 1 ||
        entry.uid !== process.getuid?.() ||
        (entry.mode & 0o777) !== 0o600)
    )
      throw new Error("Unsafe account file");
  }
  const db = readOnly
    ? new DatabaseSync(join(dir, "controller.sqlite"), {
        readOnly: true,
        allowExtension: false,
        enableDoubleQuotedStringLiterals: false,
      })
    : openState(dir);
  try {
    if (readOnly) {
      db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON");
      return db;
    }
    db.exec(`PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS installation(id INTEGER PRIMARY KEY CHECK(id=1),host TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS accounts(
        id INTEGER PRIMARY KEY, client TEXT UNIQUE NOT NULL, subject TEXT,
        revision TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('AUTHORIZED','PLAN_DISABLED','UNCERTAIN','REAUTHORIZE','DISCONNECTED')),
        expires INTEGER, sealed BLOB,
        CHECK(subject IS NOT NULL OR status IN ('REAUTHORIZE','DISCONNECTED')),
        CHECK((status IN ('AUTHORIZED','UNCERTAIN'))=(sealed IS NOT NULL)),
        CHECK((expires IS NULL)=(sealed IS NULL))
      ) STRICT`);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

type Account = {
  id: number;
  client: string;
  subject: string | null;
  revision: string;
  status:
    | "AUTHORIZED"
    | "UNVERIFIED"
    | "PLAN_DISABLED"
    | "UNCERTAIN"
    | "REAUTHORIZE"
    | "DISCONNECTED";
  expires: number | null;
  sealed: Uint8Array | null;
};

// Use the existing durable representation for a client with no verified
// subject. This also recognizes earlier invalid-code records without copying
// or migrating any sealed credentials. Verified refresh failures keep their subject.
const accountState = `id, expires, CASE WHEN status='REAUTHORIZE' AND subject IS NULL
  THEN 'UNVERIFIED' ELSE status END AS status`;

export function authStore(mode: "manage" | "read-only" = "manage") {
  const db = accountDB(mode === "read-only");
  let key: Buffer | undefined;
  function installationId() {
    const installation = db.prepare("SELECT host FROM installation").get();
    if (installation) {
      const host = String(installation.host);
      if (!/^urn:uuid:[a-f0-9-]{36}$/.test(host))
        throw new Error("Invalid installation");
      return host;
    }
    if (mode === "read-only" || db.prepare("SELECT 1 FROM accounts").get())
      throw new Error("Missing installation");
    const id = `urn:uuid:${randomUUID()}`;
    const fresh = randomBytes(32).toString("hex");
    secret(id, fresh);
    if (secret(id) !== fresh) throw new Error("Key storage failure");
    db.prepare("INSERT INTO installation VALUES(1,?)").run(id);
    key = Buffer.from(fresh, "hex");
    return id;
  }
  function unlock() {
    const id =
      mode === "read-only" ? installationId() : atomic(db, installationId);
    if (!key) {
      const value = secret(id);
      if (!/^[0-9a-f]{64}$/.test(value))
        throw new Error("Invalid installation key");
      key = Buffer.from(value, "hex");
    }
    return { id, key };
  }
  function seal(client: string, subject: string, tokens: Credentials) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", unlock().key, iv);
    cipher.setAAD(Buffer.from(JSON.stringify([client, subject])));
    return Buffer.concat([
      iv,
      cipher.update(JSON.stringify(tokens)),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
  }
  function read(account: Account) {
    const bytes = account.sealed;
    if (
      !bytes ||
      !account.subject ||
      (account.status !== "AUTHORIZED" && account.status !== "UNCERTAIN")
    )
      throw new Error("Sign-in required");
    const decipher = createDecipheriv(
      "aes-256-gcm",
      unlock().key,
      bytes.slice(0, 12),
    );
    decipher.setAAD(
      Buffer.from(JSON.stringify([account.client, account.subject])),
    );
    decipher.setAuthTag(bytes.slice(-16));
    const raw = Buffer.concat([
      decipher.update(bytes.slice(12, -16)),
      decipher.final(),
    ]);
    const tokens: Credentials = JSON.parse(raw.toString());
    if (tokens.expires !== account.expires)
      throw new Error("Invalid stored expiration");
    return tokens;
  }
  return {
    close() {
      key?.fill(0);
      db.close();
    },
    installation: () => unlock().id,
    retain(client: string) {
      openAIProfile.checkClient(client);
      // Autocommit before acknowledging the callback. A duplicate client must
      // never overwrite a prior (possibly verified) account or its revision.
      const revision = randomUUID();
      const saved = db
        .prepare(
          `INSERT INTO accounts(client,revision,status) VALUES(?,?,'REAUTHORIZE')`,
        )
        .run(client, revision);
      if (saved.changes !== 1) throw new AuthFailure("CLIENT_STORAGE_FAILED");
      return {
        id: Number(saved.lastInsertRowid),
        client,
        revision,
        status: "UNVERIFIED",
        subject: null,
        expires: null,
        sealed: null,
      } satisfies Account;
    },
    list: () =>
      db
        .prepare(`SELECT ${accountState} FROM accounts ORDER BY id`)
        .all() as Pick<Account, "id" | "status" | "expires">[],
    select(id: number) {
      const row = db
        .prepare(
          `SELECT ${accountState}, client, subject, revision, sealed FROM accounts WHERE id=?`,
        )
        .get(id) as Account | undefined;
      if (!row) throw new AuthFailure("SIGN_IN_REQUIRED");
      return row;
    },
    read,
    claim(row: Account) {
      const revision = randomUUID();
      if (
        db
          .prepare(
            "UPDATE accounts SET status='UNCERTAIN', revision=? WHERE id=? AND revision=? AND sealed IS NOT NULL",
          )
          .run(revision, row.id, row.revision).changes !== 1
      )
        throw new Error("Stale session");
      return { ...row, revision };
    },
    replace(
      previous: Account,
      client: string,
      subject: string | null,
      status: Exclude<Account["status"], "UNVERIFIED">,
      tokens?: Credentials,
    ) {
      if (previous.client !== client)
        throw new AuthFailure("ACCOUNT_CLIENT_MISMATCH");
      if (previous.subject !== null && previous.subject !== subject)
        throw new AuthFailure("ACCOUNT_SUBJECT_MISMATCH");
      if (tokens && !subject) throw new Error("Unverified identity");
      const values = [
        randomUUID(),
        status,
        tokens?.expires ?? null,
        tokens && subject ? seal(client, subject, tokens) : null,
      ] as const;
      const saved = db
        .prepare(
          `UPDATE accounts SET revision=?,status=?,expires=?,sealed=?,subject=?
        WHERE id=? AND revision=? AND client=? AND subject IS ?`,
        )
        .run(
          ...values,
          subject,
          previous.id,
          previous.revision,
          client,
          previous.subject,
        );
      if (saved.changes !== 1) throw new Error("Stale session");
      return previous.id;
    },
  };
}
