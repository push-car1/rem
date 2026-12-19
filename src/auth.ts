import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { authStore } from "./auth-store.ts";
import { AuthFailure } from "./auth-error.ts";
import { browserGrant } from "./auth-browser.ts";
import { exchange, openAIProfile, refreshForm } from "./oauth.ts";
import { revoke, signingKey, tokenEndpoint } from "./openai-auth.ts";
import { subscriptionPolicy } from "./subscription.ts";

type Store = ReturnType<typeof authStore>;
type Account = ReturnType<Store["select"]>;
const restrictions = {
  inference: subscriptionPolicy.inference,
  publication: "BLOCKED",
  additionalUsd: 0,
} as const;

function status(row: Pick<Account, "id" | "status" | "expires">) {
  const expired =
    row.status === "AUTHORIZED" && Number(row.expires) <= Date.now();
  return { account: row.id, status: expired ? "EXPIRED" : row.status };
}

async function login(store: Store, prior?: Account) {
  const host = store.installation();
  const hint =
    prior?.status === "AUTHORIZED" ? store.read(prior).idToken : undefined;
  const { form, nonce, client, registration } = await browserGrant(
    host,
    (issued) => prior ?? store.retain(issued),
    prior?.client,
    hint,
    prior?.status === "PLAN_DISABLED",
  );
  const grant = await exchange(
    openAIProfile,
    tokenEndpoint,
    form,
    signingKey,
    nonce,
  );
  if (grant.status === "REAUTHORIZE")
    throw new AuthFailure("TOKEN_EXCHANGE_FAILED");
  const subject = createHash("sha256").update(grant.subject).digest("hex");
  const id = store.replace(
    registration,
    client,
    subject,
    grant.status,
    grant.credentials,
  );
  return status(store.select(id));
}

async function renew(store: Store, account: Account) {
  if (account.status !== "AUTHORIZED")
    throw new AuthFailure("SIGN_IN_REQUIRED");
  const tokens = store.read(account);
  if (tokens.expires > Date.now()) return status(account);
  // Claim durably before sending. Lost responses never trigger a retry of a
  // potentially rotated refresh token, even across process restarts.
  const claimed = store.claim(account);
  const form = refreshForm(account.client, tokens.refresh, openAIProfile);
  const grant = await exchange(
    openAIProfile,
    tokenEndpoint,
    form,
    signingKey,
    tokens.nonce,
    tokens,
  );
  store.replace(
    claimed,
    account.client,
    account.subject,
    grant.status,
    grant.credentials,
  );
  return status(store.select(account.id));
}

async function disconnect(store: Store, account: Account) {
  const claimed = account.sealed ? store.claim(account) : account;
  let confirmed = false;
  try {
    if (account.sealed)
      confirmed =
        (await revoke(account.client, store.read(account).refresh)) &&
        account.status !== "UNCERTAIN";
  } catch {
    // Local sign-out must work even if the keyring or provider is down.
  }
  store.replace(claimed, account.client, account.subject, "DISCONNECTED");
  return {
    account: account.id,
    status: "DISCONNECTED",
    revocation: confirmed ? "CONFIRMED" : "UNCONFIRMED",
  };
}

export async function authorize(action: string, id?: number) {
  let store: Store | undefined;
  try {
    store = authStore();
    if (action === "status")
      return { ...restrictions, accounts: store.list().map(status) };
    if (action === "register" && id === undefined)
      return { ...restrictions, ...(await login(store)) };
    if (!id) throw new AuthFailure("SIGN_IN_REQUIRED");
    const account = store.select(id);
    if (account.status === "UNVERIFIED" && action !== "login")
      throw new AuthFailure("SIGN_IN_REQUIRED");
    switch (action) {
      case "login":
        return { ...restrictions, ...(await login(store, account)) };
      case "renew":
        return { ...restrictions, ...(await renew(store, account)) };
      case "disconnect":
        return { ...restrictions, ...(await disconnect(store, account)) };
      default:
        throw new AuthFailure("SIGN_IN_REQUIRED");
    }
  } catch (error) {
    if (error instanceof AuthFailure) throw error;
    // SQLite, crypto and keyring errors may carry private details.
    throw new AuthFailure("CREDENTIAL_STORAGE_FAILED");
  } finally {
    store?.close();
  }
}

export function requireTrustedSession() {
  if (
    process.platform !== "linux" ||
    !process.getuid?.() ||
    process.execArgv.length ||
    process.env.NODE_OPTIONS ||
    process.env.NODE_DEBUG ||
    process.env.NODE_DEBUG_NATIVE ||
    process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0" ||
    process.env.SSLKEYLOGFILE
  )
    throw new Error("Trusted local environment required");
}

async function cli(args: string[]) {
  const [action, label] = args;
  const global = action === "register" || action === "status";
  const selected =
    action === "login" || action === "disconnect" || action === "renew";
  if (
    !action ||
    !(
      (global && args.length === 1) ||
      (selected && args.length === 2 && /^[1-9]\d{0,8}$/.test(label!))
    )
  ) {
    console.error(
      "Usage: node src/auth.ts register | status | login N | renew N | disconnect N",
    );
    process.exitCode = 2;
    return;
  }
  requireTrustedSession();
  if (action !== "status") {
    if (!process.stdin.isTTY || !process.stdout.isTTY || !process.stderr.isTTY)
      throw new Error("Terminal required");
    const terminal = createInterface({
      input: process.stdin,
      output: process.stderr,
    });
    try {
      const operation =
        action === "register" || action === "login"
          ? "Continue with ChatGPT — request identity and ChatGPT plan usage for REM"
          : action;
      const answer = await terminal.question(
        `${operation} (${label ? `account ${label}` : "new registration"}). No inference. Type yes to proceed: `,
      );
      if (answer !== "yes") {
        process.exitCode = 1;
        return;
      }
    } finally {
      terminal.close();
    }
  }
  const result = await authorize(action, label ? Number(label) : undefined);
  console.log(JSON.stringify(result));
  if ("revocation" in result && result.revocation === "UNCONFIRMED") {
    console.error(
      "Local credentials cleared. Remote revocation not confirmed. Disconnect REM in ChatGPT Settings.",
    );
    process.exitCode = 1;
  } else if (
    "status" in result &&
    result.status !== "AUTHORIZED" &&
    result.status !== "DISCONNECTED"
  )
    process.exitCode = 1;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    await cli(process.argv.slice(2));
  } catch (error) {
    // Never print exceptions, response bodies, identities, or OAuth URLs.
    const code =
      error instanceof AuthFailure ? error.code : "LOCAL_AUTHORIZATION_FAILED";
    console.error(
      `REM authorization stopped: ${code}. Check local status. No inference. Do not retry uncertain requests.`,
    );
    process.exitCode = 1;
  }
}
