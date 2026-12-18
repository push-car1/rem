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
import { authorize } from "../src/auth.ts";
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
let form: URLSearchParams;
let revokePath: string;

function signed() {
  const now = Math.floor(Date.now() / 1000);
  const encode = (obj: unknown) =>
    Buffer.from(JSON.stringify(obj, null, 1)).toString("base64url");
  const content = [
    encode({ alg: "RS256", kid: jwk.kid }),
    encode({
      iss: issuer,
      sub: "fixture-subject",
      aud: id,
      iat: now,
      exp: now + 3600,
      nonce: params.get("nonce"),
      ...fields,
    }),
  ].join(".");
  return `${content}.${sign("RSA-SHA256", Buffer.from(content), privateKey).toString("base64url")}`;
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
    state: params.get("state")!,
    code: "fixture-code",
  });
  if (params.get("client_id") === "dynamic_agent_client")
    query.set("client_id", id);
  if (redirectError) query.set("error", redirectError);
  const answer = await local(`${callback}?${query}`);
  expect(answer.code).toBe(redirectError ? 400 : 200);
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
    getuid: () => 1000,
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
  await expect(authorize("login", 1)).rejects.toThrow("mismatch");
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
  await expect(register()).rejects.toThrow();
  await listener;
  expect(fake.https).not.toHaveBeenCalled();
  redirectError = "";
  scope = "openid profile email";
  expect(await register()).toEqual({ ...expected, status: "PLAN_DISABLED" });
  await expect(authorize("renew", 1)).rejects.toThrow("Sign-in");
  scope = grants;
  expect(await authorize("login", 1)).toEqual(expected);
  await listener;
  expect(params.get("prompt")).toBe("consent");
});

test.each([{ aud: "other" }, { iss: "other" }, { nonce: "bad" }, { exp: 0 }])(
  "invalid signed identity %# cannot create an account",
  async (change) => {
    fields = change;
    await expect(register()).rejects.toThrow("Invalid token response");
    await listener;
    expect(await authorize("status")).toMatchObject({ accounts: [] });
  },
);

test("an invalid first code saves only the client for a separately requested fresh login", async () => {
  fake.https.mockImplementationOnce(reply(400, '{"error":"invalid_grant"}'));
  expect(await register()).toEqual({ ...expected, status: "REAUTHORIZE" });
  const state = params.get("state");
  const host = params.get("ext_agent_host_id");
  await expect(authorize("renew", 1)).rejects.toThrow("Sign-in");
  expect(fake.https).toHaveBeenCalledTimes(1);
  expect(fake.desktop).toHaveBeenCalledTimes(1);
  expect(await authorize("login", 1)).toEqual(expected);
  await listener;
  expect(params.get("state")).not.toBe(state);
  expect(params.get("ext_agent_host_id")).toBe(host);
  expect(params.get("client_id")).toBe(id);
  expect(params.has("id_token_hint")).toBe(false);
  fields = { sub: "changed" };
  await expect(authorize("login", 1)).rejects.toThrow("mismatch");
  await listener;
});

test("token endpoint denial creates no registration or identity", async () => {
  fake.https.mockImplementationOnce(reply(400, '{"error":"access_denied"}'));
  await expect(register()).rejects.toThrow("declined");
  await listener;
  expect(await authorize("status")).toMatchObject({ accounts: [] });
});

test("refresh is exclusive, rotates durably and clears unusable tokens", async () => {
  await register();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.advanceTimersByTime(3600001);
  const first = authorize("renew", 1);
  await expect(authorize("renew", 1)).rejects.toThrow("Sign-in required");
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
  await expect(authorize("renew", 1)).rejects.toThrow("Sign-in");
});

test("ambiguous rotation is never retried and is not reported as signed out", async () => {
  await register();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.advanceTimersByTime(3600001);
  fake.https.mockImplementationOnce(reply(503, '{"error":"invalid_grant"}'));
  await expect(authorize("renew", 1)).rejects.toThrow("unavailable");
  await expect(authorize("renew", 1)).rejects.toThrow("Sign-in");
  expect(await authorize("status")).toMatchObject({
    accounts: [{ status: "UNCERTAIN" }],
  });
  expect(fake.https).toHaveBeenCalledTimes(3);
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
  await expect(authorize("renew", 1)).rejects.toThrow("Sign-in");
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
  await expect(authorize("renew", 1)).rejects.toThrow("Sign-in");
});

test("reject redirects, oversized bodies, ambiguous or unsuitable signing keys without additional requests", async () => {
  fake.https.mockImplementationOnce(reply(307, "{}"));
  await expect(tokenEndpoint(new URLSearchParams())).rejects.toThrow();
  fake.https.mockImplementationOnce(reply(200, "x".repeat(131073)));
  await expect(tokenEndpoint(new URLSearchParams())).rejects.toThrow("large");
  for (const keys of [
    [],
    [jwk, jwk],
    [{ ...jwk, use: "enc" }],
    [{ ...jwk, alg: "HS256" }],
  ]) {
    fake.https.mockImplementationOnce(reply(200, JSON.stringify({ keys })));
    await expect(signingKey(jwk.kid)).rejects.toThrow("key");
  }
  fake.https.mockImplementationOnce(
    reply(
      200,
      JSON.stringify({ issuer: "wrong", revocation_endpoint: revokePath }),
    ),
  );
  await expect(revoke(id, "not-a-token")).rejects.toThrow("discovery");
  expect(fake.https).toHaveBeenCalledTimes(7);
});

test("keyring failure stops before registration; linked and nonprivate state cannot be opened", async () => {
  fake.keyring.mockReturnValueOnce({ status: 1 });
  await expect(register()).rejects.toThrow("Secret Service");
  expect(fake.desktop).not.toHaveBeenCalled();
  const path = join(fake.home, ".rem-chatgpt/controller.sqlite");
  chmodSync(path, 0o644);
  await expect(authorize("status")).rejects.toThrow("Unsafe");
  rmSync(path);
  symlinkSync("missing", path);
  await expect(authorize("status")).rejects.toThrow("Unsafe");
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
