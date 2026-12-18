import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { generateKeyPairSync, sign, createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { get } from "node:http";
import { join } from "node:path";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { authorize } from "../src/auth.ts";
import { authStore } from "../src/auth-store.ts";
import { revoke, signingKey, tokenEndpoint } from "../src/openai-auth.ts";
import { issuer } from "../src/oauth.ts";

// An actual ephemeral loopback callback; all outbound HTTPS, desktop, keyring
// and account-home access is replaced before importing the production modules.
const fake = vi.hoisted(() => ({
  home: "",
  https: vi.fn(),
  desktop: vi.fn(),
  keyring: vi.fn(),
  question: vi.fn(),
}));
vi.mock("node:readline/promises", () => ({
  createInterface: () => ({ question: fake.question, close: vi.fn() }),
}));
vi.mock("node:os", async (original) => ({
  ...(await original<typeof import("node:os")>()),
  userInfo: () => ({ homedir: fake.home }),
}));
vi.mock("node:https", () => ({ request: fake.https }));
vi.mock("node:child_process", () => ({
  spawn: fake.desktop,
  spawnSync: fake.keyring,
}));

const { publicKey, privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const jwk = {
  ...publicKey.export({ format: "jwk" }),
  kid: "current",
  alg: "RS256",
  use: "sig",
};
const id = "oaiapp_test_account";
const grants =
  "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const authPath = "/api/accounts/oauth/token";
let params: URLSearchParams;
let secret: string;
let fields: Record<string, unknown>;
let scope: string;
let seq: number;
let listener: Promise<void>;
let redirectError: string;
let wrongState: boolean;
let callbackStatus: number;
let form: URLSearchParams;
let revokePath: string;

function signParts(header: string, payload: string) {
  const content = [header, payload]
    .map((part) => Buffer.from(part).toString("base64url"))
    .join(".");
  return `${content}.${sign("RSA-SHA256", Buffer.from(content), privateKey).toString("base64url")}`;
}
function signed(header = {}) {
  const now = Math.floor(Date.now() / 1000);
  return signParts(
    JSON.stringify({ alg: "RS256", kid: jwk.kid, ...header }),
    JSON.stringify(
      {
        iss: issuer,
        sub: "fixture-subject",
        aud: id,
        iat: now,
        exp: now + 3600,
        nonce: params.get("nonce"),
        ...fields,
      },
      null,
      1,
    ),
  );
}

function local(url: string, headers = {}) {
  const target = new URL(url);
  if (target.hostname !== "127.0.0.1" || target.protocol !== "http:")
    throw new Error("Expected loopback");
  return new Promise<{ code: number; location?: string }>((resolve, reject) => {
    get(target, { headers, agent: false }, (res) => {
      res.resume();
      resolve({ code: res.statusCode!, location: res.headers.location });
    }).on("error", reject);
  });
}
async function browser(start: string) {
  const response = await local(start);
  const link = new URL(response.location!);
  expect(link.origin + link.pathname).toBe(issuer + "/api/accounts/authorize");
  params = link.searchParams;
  const callback = params.get("redirect_uri")!;
  expect(callback).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
  expect((await local(start)).code).toBe(404);
  expect((await local(callback + "?code=bad", { host: "other" })).code).toBe(
    400,
  );
  const query = new URLSearchParams({
    state: wrongState ? "wrong-state" : params.get("state")!,
    code: `fixture-code-${params.get("state")}`,
  });
  if (params.get("client_id") === "dynamic_agent_client")
    query.set("client_id", id);
  if (redirectError) query.set("error", redirectError);
  const answer = await local(`${callback}?${query}`);
  expect(answer.code).toBe(redirectError || wrongState ? 400 : callbackStatus);
}
function reply(statusCode: number, body: string) {
  return (options: { path: string }, receive: (res: EventEmitter) => void) => {
    return {
      on: vi.fn(),
      end(input: string) {
        if (input) form = new URLSearchParams(input);
        const res = Object.assign(new EventEmitter(), {
          statusCode,
          complete: true,
          destroy(error: Error) {
            res.emit("error", error);
          },
        });
        receive(res);
        res.emit("data", Buffer.from(body));
        res.emit("end");
      },
    };
  };
}
beforeEach(() => {
  fake.home = mkdtempSync(join(tmpdir(), "rem-auth-"));
  secret = "";
  fields = {};
  scope = grants;
  seq = 0;
  redirectError = "";
  wrongState = false;
  callbackStatus = 200;
  revokePath = issuer + "/fixture/revoke";
  fake.keyring.mockImplementation((_cmd, [action], opts) => {
    if (action === "store") secret = opts.input;
    return { status: 0, stdout: secret };
  });
  fake.desktop.mockImplementation((_cmd, [url]) => {
    const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
    listener = browser(url).catch((error) => {
      child.emit("error", error);
      throw error;
    });
    return child;
  });
  fake.https.mockImplementation((opts, receive) => {
    let value: unknown;
    if (opts.path === authPath) {
      seq++;
      value = {
        access_token: `fixture-access-${seq}`,
        refresh_token: `fixture-refresh-${seq}`,
        token_type: "Bearer",
        expires_in: 3600,
        scope,
        id_token: signed(),
      };
    } else if (opts.path === "/.well-known/jwks.json") value = { keys: [jwk] };
    else if (opts.path === "/.well-known/openid-configuration")
      value = { issuer, revocation_endpoint: revokePath };
    else if (opts.path !== "/fixture/revoke")
      throw new Error("Unexpected route");
    return reply(200, JSON.stringify(value) ?? "")(opts, receive);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  rmSync(fake.home, { recursive: true });
});
async function register() {
  const result = await authorize("register");
  await listener;
  return result;
}
const expected = {
  account: 1,
  status: "AUTHORIZED",
  inference: "BLOCKED",
  additionalUsd: 0,
  publication: "BLOCKED",
};

async function expectIncomplete() {
  fake.keyring.mockClear();
  const requests = fake.https.mock.calls.length;
  expect(await authorize("status")).toEqual({
    inference: "BLOCKED",
    publication: "BLOCKED",
    additionalUsd: 0,
    accounts: [{ account: 1, status: "UNVERIFIED" }],
  });
  const store = authStore();
  try {
    const row = store.select(1);
    expect(row).toMatchObject({
      client: id,
      status: "UNVERIFIED",
      subject: null,
      expires: null,
      sealed: null,
    });
    expect(() => store.read(row)).toThrow("Sign-in required");
  } finally {
    store.close();
  }
  for (const action of ["renew", "disconnect"])
    await expect(authorize(action, 1)).rejects.toThrow("SIGN_IN_REQUIRED");
  expect(fake.keyring).not.toHaveBeenCalled();
  expect(fake.https).toHaveBeenCalledTimes(requests);
}

async function cli(args: string[], tty = true) {
  const oldExit = process.exitCode;
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const terminal = Object.fromEntries(
    ["stdin", "stdout", "stderr"].map((key) => [key, { isTTY: tty }]),
  );
  vi.stubGlobal("process", {
    ...process,
    ...terminal,
    env: {},
    // Simulate a non-root terminal; filesystem checks still use the fixture owner's uid.
    getuid: vi.fn(process.getuid).mockReturnValueOnce(1000),
    argv: [process.execPath, join(process.cwd(), "src/auth.ts"), ...args],
    execArgv: [],
    exitCode: 0,
  });
  try {
    vi.resetModules();
    await import("../src/auth.ts");
    return {
      code: process.exitCode,
      output: JSON.stringify([log.mock.calls, error.mock.calls]),
    };
  } finally {
    vi.unstubAllGlobals();
    process.exitCode = oldExit;
    log.mockRestore();
    error.mockRestore();
  }
}

test("registration requires an interactive terminal and explicit consent; diagnostics never echo errors or user input", async () => {
  expect((await cli(["register", "private-input"])).code).toBe(2);
  expect((await cli(["register"], false)).code).toBe(1);
  expect(fake.question).not.toHaveBeenCalled();
  fake.question.mockResolvedValueOnce("no");
  expect((await cli(["register"])).code).toBe(1);
  expect(fake.keyring).not.toHaveBeenCalled();
  fake.question.mockResolvedValueOnce("yes");
  fake.keyring.mockImplementationOnce(() => {
    throw new Error("private-input");
  });
  const failure = await cli(["register"]);
  expect(failure.code).toBe(1);
  expect(failure.output).toContain("CREDENTIAL_STORAGE_FAILED");
  expect(failure.output).not.toContain("private-input");
  expect(fake.desktop).not.toHaveBeenCalled();
  expect(fake.https).not.toHaveBeenCalled();
});

test("interactive PKCE registration binds the issued client, uses encrypted storage and never dispatches inference", async () => {
  expect(await register()).toEqual(expected);
  expect(params.get("client_id")).toBe("dynamic_agent_client");
  expect(params.get("scope")).toBe(grants);
  expect(params.get("agent_name_hint")).toContain("REM");
  expect(form.get("client_id")).toBe(id);
  expect(form.get("redirect_uri")).toBe(params.get("redirect_uri"));
  expect(
    createHash("sha256").update(form.get("code_verifier")!).digest("base64url"),
  ).toBe(params.get("code_challenge"));
  expect(fake.https.mock.calls.map(([o]) => o.path)).toEqual([
    authPath,
    "/.well-known/jwks.json",
  ]);
  for (const [opts] of fake.https.mock.calls)
    expect(opts).toMatchObject({
      hostname: "auth.openai.com",
      port: 443,
      rejectUnauthorized: true,
      agent: false,
    });
  const dir = join(fake.home, ".rem-chatgpt");
  expect(statSync(dir).mode & 0o777).toBe(0o700);
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const data = readFileSync(path);
    for (const privateValue of [
      secret,
      "fixture-subject",
      "fixture-access-1",
      "fixture-refresh-1",
      params.get("nonce")!,
    ])
      expect(data.includes(privateValue)).toBe(false);
  }
  fake.keyring.mockClear();
  expect(await authorize("status")).toEqual({
    inference: "BLOCKED",
    publication: "BLOCKED",
    additionalUsd: 0,
    accounts: [{ account: 1, status: "AUTHORIZED" }],
  });
  expect(fake.keyring).not.toHaveBeenCalled();
  expect(fake.https).toHaveBeenCalledTimes(2);
});

test("returning user is bound to the verified subject; hints never enter launcher arguments", async () => {
  await register();
  const host = params.get("ext_agent_host_id");
  fields = { sub: "different" };
  await expect(authorize("login", 1)).rejects.toThrow(
    "ACCOUNT_SUBJECT_MISMATCH",
  );
  await listener;
  expect(params.get("ext_agent_host_id")).toBe(host);
  expect(params.has("agent_name_hint")).toBe(false);
  expect(params.get("client_id")).toBe(id);
  expect(params.has("id_token_hint")).toBe(true);
  expect(JSON.stringify(fake.desktop.mock.calls)).not.toContain(
    params.get("id_token_hint"),
  );
  expect(await authorize("renew", 1)).toEqual(expected);
  expect(seq).toBe(2);
});

test("denial stops before token exchange; identity without consent permits explicit reconsent only", async () => {
  redirectError = "access_denied";
  await expect(register()).rejects.toThrow("CALLBACK_REJECTED");
  await listener;
  expect(await authorize("status")).toMatchObject({ accounts: [] });
  expect(fake.https).not.toHaveBeenCalled();
  redirectError = "";
  scope = "openid profile email";
  expect(await register()).toEqual({ ...expected, status: "PLAN_DISABLED" });
  await expect(authorize("renew", 1)).rejects.toThrow("SIGN_IN_REQUIRED");
  scope = grants;
  expect(await authorize("login", 1)).toEqual(expected);
  await listener;
  expect(params.get("prompt")).toBe("consent");
});

const instant = 1800000000;
test.each([
  [{ iss: issuer + "/" }, "ID_TOKEN_ISSUER_MISMATCH"],
  [{ iss: undefined }, "ID_TOKEN_ISSUER_MISMATCH"],
  [{ aud: "other" }, "ID_TOKEN_AUDIENCE_MISMATCH"],
  [{ aud: "dynamic_agent_client" }, "ID_TOKEN_AUDIENCE_MISMATCH"],
  [{ aud: "https://api.openai.com/v1" }, "ID_TOKEN_AUDIENCE_MISMATCH"],
  [{ aud: [] }, "ID_TOKEN_AUDIENCE_MISMATCH"],
  [{ aud: ["other"] }, "ID_TOKEN_AUDIENCE_MISMATCH"],
  [{ aud: [id, "other"], azp: id }, "ID_TOKEN_AUDIENCE_MISMATCH"],
  [{ aud: [id, id] }, "ID_TOKEN_AUDIENCE_MISMATCH"],
  [{ aud: [id], azp: "other" }, "ID_TOKEN_AZP_MISMATCH"],
  [{ nonce: undefined }, "ID_TOKEN_NONCE_MISSING"],
  [{ nonce: "bad" }, "ID_TOKEN_NONCE_MISMATCH"],
  [{ nonce: null }, "ID_TOKEN_NONCE_MISMATCH"],
  [{ exp: undefined }, "ID_TOKEN_EXPIRY_INVALID"],
  [{ exp: String(instant + 60) }, "ID_TOKEN_EXPIRY_INVALID"],
  [{ exp: instant }, "ID_TOKEN_EXPIRED"],
  [{ exp: instant - 0.01 }, "ID_TOKEN_EXPIRED"],
  [{ iat: undefined }, "ID_TOKEN_IAT_INVALID"],
  [{ iat: instant + 1, exp: instant + 1 }, "ID_TOKEN_IAT_INVALID"],
  [{ iat: instant + 5.01 }, "ID_TOKEN_IAT_FUTURE"],
  [{ nbf: "invalid" }, "ID_TOKEN_NBF_INVALID"],
  [{ nbf: instant + 0.01 }, "ID_TOKEN_NOT_YET_VALID"],
  [{ sub: undefined }, "ID_TOKEN_SUBJECT_INVALID"],
  [{ sub: "  " }, "ID_TOKEN_SUBJECT_INVALID"],
  [{ sub: "a".repeat(256) }, "ID_TOKEN_SUBJECT_INVALID"],
  [{ sid: " " }, "ID_TOKEN_SESSION_INVALID"],
] as const)(
  "invalid signed identity %# reports only the failed check after verification",
  async (change, code) => {
    vi.useFakeTimers({ toFake: ["Date"], now: instant * 1000 });
    fields = change;
    await expect(register()).rejects.toMatchObject({ code, message: code });
    await listener;
    await expectIncomplete();
  },
);

test("a singleton OIDC audience, opaque subject and bounded issuance skew are compatible", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: instant * 1000 });
  fields = {
    aud: [id],
    azp: id,
    sub: "case Sensitive",
    iat: instant + 5,
    nbf: instant,
    exp: instant + 60.25,
  };
  expect(await register()).toEqual(expected);
  fields = { sub: "case Sensitive", iat: instant - 0.25 };
  expect(await authorize("login", 1)).toEqual(expected);
  await listener;
});

test.each([
  [() => signed({ alg: "none" }), "ID_TOKEN_ALGORITHM_INVALID"],
  [() => signed({ kid: "" }), "ID_TOKEN_KID_INVALID"],
  [() => signed({ jwk }), "ID_TOKEN_HEADER_INVALID"],
  [() => signed({ kid: "unknown" }), "SIGNING_KEY_NOT_FOUND"],
  [() => signParts("not-json", "private"), "ID_TOKEN_HEADER_INVALID"],
  [
    () => signParts(JSON.stringify({ alg: "RS256", kid: jwk.kid }), "not-json"),
    "ID_TOKEN_CLAIMS_INVALID",
  ],
  [() => signed().replace(/\.[^.]+$/, ".AAAA"), "ID_TOKEN_SIGNATURE_INVALID"],
  [() => signed().replace(/\.[^.]+$/, ".%%%"), "ID_TOKEN_SIGNATURE_INVALID"],
] as const)(
  "JWT validation stops at the first failed step %#",
  async (makeToken, code) => {
    fields = { iss: "untrusted-issuer" };
    fake.https.mockImplementationOnce((opts, receive) =>
      reply(200, JSON.stringify({ id_token: makeToken() }))(opts, receive),
    );
    await expect(register()).rejects.toMatchObject({ code, message: code });
    await listener;
    await expectIncomplete();
  },
);

test("an invalid first code saves only the client for a separately requested fresh login", async () => {
  fake.https.mockImplementationOnce(reply(400, '{"error":"invalid_grant"}'));
  await expect(register()).rejects.toThrow("TOKEN_EXCHANGE_FAILED");
  await listener;
  await expectIncomplete();
  const state = params.get("state");
  const host = params.get("ext_agent_host_id");
  await expect(authorize("renew", 1)).rejects.toThrow("SIGN_IN_REQUIRED");
  expect(fake.https).toHaveBeenCalledTimes(1);
  expect(fake.desktop).toHaveBeenCalledTimes(1);
  expect(await authorize("login", 1)).toEqual(expected);
  await listener;
  expect(params.get("state")).not.toBe(state);
  expect(params.get("ext_agent_host_id")).toBe(host);
  expect(params.get("client_id")).toBe(id);
  expect(params.has("id_token_hint")).toBe(false);
  fields = { sub: "changed" };
  await expect(authorize("login", 1)).rejects.toThrow(
    "ACCOUNT_SUBJECT_MISMATCH",
  );
  await listener;
});

test("token endpoint denial retains the client, never a verified identity", async () => {
  fake.https.mockImplementationOnce(reply(400, '{"error":"access_denied"}'));
  await expect(register()).rejects.toThrow("TOKEN_EXCHANGE_FAILED");
  await listener;
  await expectIncomplete();
});

test("a failed launcher reports only the browser stage and saves nothing", async () => {
  fake.desktop.mockImplementationOnce(() => {
    throw new Error("private-launcher-detail");
  });
  await expect(register()).rejects.toThrow(/^BROWSER_AUTHORIZATION_FAILED$/);
  expect(await authorize("status")).toMatchObject({ accounts: [] });
  expect(fake.https).not.toHaveBeenCalled();
});

test("incomplete token set after valid identity cannot promote the client", async () => {
  fake.https.mockImplementationOnce((opts, receive) =>
    reply(200, JSON.stringify({ scope: grants, id_token: signed() }))(
      opts,
      receive,
    ),
  );
  await expect(register()).rejects.toThrow(/^TOKEN_RESPONSE_INVALID$/);
  await listener;
  expect(fake.https).toHaveBeenCalledTimes(2);
  await expectIncomplete();
});

test("wrong state cannot persist a client or start the exchange", async () => {
  wrongState = true;
  await expect(register()).rejects.toThrow("CALLBACK_REJECTED");
  await listener;
  expect(await authorize("status")).toMatchObject({ accounts: [] });
  expect(fake.https).not.toHaveBeenCalled();
});

test("a duplicate issued client fails before callback acknowledgement and cannot replace an existing grant", async () => {
  await register();
  callbackStatus = 500;
  await expect(register()).rejects.toThrow("CLIENT_STORAGE_FAILED");
  await listener;
  expect(fake.https).toHaveBeenCalledTimes(2);
  expect(await authorize("renew", 1)).toEqual(expected);
});

test.each([
  [503, '{"error":"private-provider-detail"}', "TOKEN_EXCHANGE_FAILED"],
  [200, "malformed-private-provider-detail", "TOKEN_RESPONSE_INVALID"],
  [200, '{"id_token":"private-provider-detail"}', "ID_TOKEN_MALFORMED"],
] as const)(
  "CLI only reports the failed stage after HTTP %i (case %#)",
  async (http, body, stage) => {
    fake.https.mockImplementationOnce(reply(http, body));
    fake.question.mockResolvedValueOnce("yes");
    const result = await cli(["register"]);
    await listener;
    expect(result.code).toBe(1);
    expect(result.output).toContain(stage);
    for (const sensitive of [
      "private-provider-detail",
      id,
      "fixture-code",
      params.get("state"),
      params.get("nonce"),
      form.get("code_verifier"),
      secret,
    ])
      expect(result.output).not.toContain(sensitive);
    await expectIncomplete();
  },
);

test("CLI failure on a saved unverified client discloses no identity or nonce and retains the installation", async () => {
  fields = { aud: "wrong-audience" };
  await expect(register()).rejects.toThrow("ID_TOKEN_AUDIENCE_MISMATCH");
  await listener;
  const first = params;
  fields = { sub: "private-subject", nonce: first.get("nonce") };
  fake.question.mockResolvedValueOnce("yes");
  const result = await cli(["login", "1"]);
  await listener;
  expect(result.code).toBe(1);
  expect(result.output).toBe(
    JSON.stringify([
      [],
      [
        [
          "REM authorization stopped: ID_TOKEN_NONCE_MISMATCH. Check local status. No inference. Do not retry uncertain requests.",
        ],
      ],
    ]),
  );
  expect(params.get("client_id")).toBe(id);
  expect(params.get("ext_agent_host_id")).toBe(first.get("ext_agent_host_id"));
  expect(params.get("nonce")).not.toBe(first.get("nonce"));
  await expectIncomplete();
});

test("signing-key failure never activates tokens; fresh login reuses only the client and host", async () => {
  const endpoint = fake.https.getMockImplementation()!;
  fake.https
    .mockImplementationOnce(endpoint)
    .mockImplementationOnce(reply(503, "private-provider-detail"));
  await expect(register()).rejects.toThrow("SIGNING_KEYS_UNAVAILABLE");
  await listener;
  const original = params;
  await expectIncomplete();
  expect(await authorize("login", 1)).toEqual(expected);
  await listener;
  expect(params.get("client_id")).toBe(id);
  expect(params.get("ext_agent_host_id")).toBe(
    original.get("ext_agent_host_id"),
  );
  for (const field of ["state", "nonce", "code_challenge"])
    expect(params.get(field)).not.toBe(original.get(field));
  expect(params.has("id_token_hint")).toBe(false);
});

test("failure committing verified credentials leaves only the original client on restart", async () => {
  await authorize("status");
  const db = new DatabaseSync(
    join(fake.home, ".rem-chatgpt/controller.sqlite"),
  );
  try {
    db.exec(`CREATE TRIGGER fail_seal BEFORE UPDATE OF sealed ON accounts
      BEGIN SELECT RAISE(ABORT, 'private-storage-detail'); END`);
    await expect(register()).rejects.toThrow(/^CREDENTIAL_STORAGE_FAILED$/);
    await listener;
    expect(fake.https).toHaveBeenCalledTimes(2);
    await expectIncomplete();
    db.exec("DROP TRIGGER fail_seal");
    expect(await authorize("login", 1)).toEqual(expected);
    await listener;
  } finally {
    db.close();
  }
});

test("refresh is exclusive, rotates durably and clears unusable tokens", async () => {
  await register();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.advanceTimersByTime(3600001);
  const first = authorize("renew", 1);
  await expect(authorize("renew", 1)).rejects.toThrow("SIGN_IN_REQUIRED");
  expect(await first).toEqual(expected);
  expect(Object.fromEntries(form)).toEqual({
    client_id: id,
    grant_type: "refresh_token",
    refresh_token: "fixture-refresh-1",
    resource: "https://api.openai.com/v1",
  });
  vi.advanceTimersByTime(3600001);
  fake.https.mockImplementationOnce(
    reply(400, JSON.stringify({ error: "invalid_grant" })),
  );
  expect(await authorize("renew", 1)).toMatchObject({ status: "REAUTHORIZE" });
  expect(form.get("refresh_token")).toBe("fixture-refresh-2");
  await expect(authorize("renew", 1)).rejects.toThrow("SIGN_IN_REQUIRED");
});

test("renewal permits an omitted nonce but never a changed verified subject", async () => {
  await register();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.advanceTimersByTime(3600001);
  fields = { nonce: undefined };
  expect(await authorize("renew", 1)).toEqual(expected);
  vi.advanceTimersByTime(3600001);
  fields = { nonce: undefined, sub: "changed" };
  await expect(authorize("renew", 1)).rejects.toThrow(
    "ACCOUNT_SUBJECT_MISMATCH",
  );
  expect(await authorize("status")).toMatchObject({
    accounts: [{ status: "UNCERTAIN" }],
  });
});

test("ambiguous rotation is never retried and is not reported as signed out", async () => {
  await register();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.advanceTimersByTime(3600001);
  fake.https.mockImplementationOnce(reply(503, '{"error":"invalid_grant"}'));
  await expect(authorize("renew", 1)).rejects.toThrow("TOKEN_EXCHANGE_FAILED");
  await expect(authorize("renew", 1)).rejects.toThrow("SIGN_IN_REQUIRED");
  expect(await authorize("status")).toMatchObject({
    accounts: [{ status: "UNCERTAIN" }],
  });
  expect(fake.https).toHaveBeenCalledTimes(3);
});

test("SIGKILL at the first exchange boundary leaves a durable unverified client", async () => {
  // Inline child gets only a temporary home. Replace system integrations before
  // loading REM, and kill the child instead of sending any HTTPS request.
  const { spawnSync } =
    await vi.importActual<typeof import("node:child_process")>(
      "node:child_process",
    );
  const child = spawnSync(process.execPath, ["--input-type=module", "-"], {
    cwd: fake.home,
    env: { HOME: fake.home, PATH: "/usr/bin:/bin" },
    timeout: 5000,
    encoding: "utf8",
    input: `
      import os from "node:os";
      import child from "node:child_process";
      import { EventEmitter } from "node:events";
      import { get } from "node:http";
      import https from "node:https";
      import { syncBuiltinESMExports } from "node:module";
      os.userInfo = () => ({ homedir: process.cwd() });
      let key;
      child.spawnSync = (_, [action], options) => {
        if (action === "store") key = options.input;
        return {status:0, stdout:key};
      };
      child.spawn = (_, [start]) => {
        if (new URL(start).hostname !== "127.0.0.1") throw new Error("Not loopback");
        get(start, response => {
          response.resume();
          const params = new URL(response.headers.location).searchParams;
          const callback = new URL(params.get("redirect_uri"));
          if (callback.origin !== new URL(start).origin) throw new Error("Not loopback");
          callback.search = new URLSearchParams({client_id:"${id}", code:"fixture-code", state:params.get("state")});
          get(callback, result => result.resume());
        });
        return Object.assign(new EventEmitter(), { unref() {} });
      };
      https.request = options => {
        if (options.path !== "${authPath}") throw new Error("Unexpected route");
        process.kill(process.pid,"SIGKILL");
      };
      syncBuiltinESMExports();
      const {authorize} = await import("${new URL("../src/auth.ts", import.meta.url).href}");
      await authorize("register");
    `,
  });
  expect(child.error).toBeUndefined();
  expect(child.signal, child.stderr).toBe("SIGKILL");
  await expectIncomplete();
});

test("disconnect revokes only at the discovered issuer endpoint and retains the registration without tokens", async () => {
  await register();
  expect(await authorize("disconnect", 1)).toMatchObject({
    status: "DISCONNECTED",
    revocation: "CONFIRMED",
  });
  expect(Object.fromEntries(form)).toEqual({
    client_id: id,
    token_type_hint: "refresh_token",
    token: "fixture-refresh-1",
  });
  await expect(authorize("renew", 1)).rejects.toThrow("SIGN_IN_REQUIRED");
  expect(await authorize("login", 1)).toEqual(expected);
  await listener;
  expect(params.get("client_id")).toBe(id);
  expect(params.has("id_token_hint")).toBe(false);
});

test("hostile discovery cannot redirect a secret or prevent local disconnection", async () => {
  await register();
  revokePath = "https://unauthorized.invalid/revoke";
  expect(await authorize("disconnect", 1)).toMatchObject({
    status: "DISCONNECTED",
    revocation: "UNCONFIRMED",
  });
  expect(fake.https).toHaveBeenCalledTimes(3);
  await expect(authorize("renew", 1)).rejects.toThrow("SIGN_IN_REQUIRED");
});

test("reject redirects, oversized bodies, ambiguous or unsuitable signing keys without additional requests", async () => {
  fake.https.mockImplementationOnce(reply(307, "{}"));
  await expect(tokenEndpoint(new URLSearchParams())).rejects.toThrow();
  fake.https.mockImplementationOnce(reply(200, "x".repeat(131073)));
  await expect(tokenEndpoint(new URLSearchParams())).rejects.toThrow("large");
  for (const [keys, code] of [
    [[], "SIGNING_KEY_NOT_FOUND"],
    [[jwk, jwk], "SIGNING_KEY_AMBIGUOUS"],
    [[{ ...jwk, use: "enc" }], "SIGNING_KEY_INVALID"],
    [[{ ...jwk, alg: "HS256" }], "SIGNING_KEY_INVALID"],
    [[{ ...jwk, e: "AQ" }], "SIGNING_KEY_INVALID"],
    [[{ ...jwk, n: jwk.n + "!" }], "SIGNING_KEY_INVALID"],
    [[{ ...jwk, n: "AQAB" }], "SIGNING_KEY_INVALID"],
  ] as const) {
    fake.https.mockImplementationOnce(reply(200, JSON.stringify({ keys })));
    await expect(signingKey(jwk.kid)).rejects.toThrow(code);
  }
  fake.https.mockImplementationOnce(
    reply(
      200,
      JSON.stringify({ issuer: "wrong", revocation_endpoint: revokePath }),
    ),
  );
  await expect(revoke(id, "not-a-token")).rejects.toThrow("discovery");
  expect(fake.https).toHaveBeenCalledTimes(10);
});

test("keyring failure stops before registration; linked and nonprivate state cannot be opened", async () => {
  fake.keyring.mockReturnValueOnce({ status: 1 });
  await expect(register()).rejects.toThrow("CREDENTIAL_STORAGE_FAILED");
  expect(fake.desktop).not.toHaveBeenCalled();
  const path = join(fake.home, ".rem-chatgpt/controller.sqlite");
  chmodSync(path, 0o644);
  expect(() => authStore()).toThrow("Unsafe account file");
  await expect(authorize("status")).rejects.toThrow(
    "CREDENTIAL_STORAGE_FAILED",
  );
  rmSync(path);
  symlinkSync("missing", path);
  expect(() => authStore()).toThrow("Unsafe account file");
  await expect(authorize("status")).rejects.toThrow(
    "CREDENTIAL_STORAGE_FAILED",
  );
});

test("wrong vault key fails closed without replacing it or exposing credentials", async () => {
  await register();
  secret = "0".repeat(64);
  await expect(authorize("renew", 1)).rejects.toThrow();
  expect(await authorize("disconnect", 1)).toMatchObject({
    status: "DISCONNECTED",
    revocation: "UNCONFIRMED",
  });
  expect(
    fake.keyring.mock.calls.filter(([, args]) => args[0] === "store"),
  ).toHaveLength(1);
});
