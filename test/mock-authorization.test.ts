import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import {
  chmodSync,
  linkSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mockAuthorization } from "../src/mock-authorization.ts";

const client = "oaiapp_mock_rem";
const callback = "http://127.0.0.1:1455/auth/callback";
const scope =
  "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const endpoint = vi.fn<(form: URLSearchParams) => Promise<unknown>>();
let root: string;
let store: ReturnType<typeof mockAuthorization>;
type Pending = ReturnType<typeof store.begin>;
const seconds = () => Math.floor(Date.now() / 1000);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  root = mkdtempSync(join(tmpdir(), "rem-mock-auth-"));
  store = mockAuthorization(root, publicKey, endpoint);
});
afterEach(() => {
  store.close();
  endpoint.mockReset();
  vi.useRealTimers();
  rmSync(root, { recursive: true });
});
function redirect(pending: Pending, id: string | null = client) {
  const query = new URLSearchParams({
    code: "mock-code",
    state: pending.params.get("state")!,
  });
  if (id) query.set("client_id", id);
  return `${pending.params.get("redirect_uri")}?${query}`;
}
function jwt(pending: Pending, claims = {}, header = {}) {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const data = [
    encode({ alg: "RS256", kid: "rem-fixture", ...header }),
    encode({
      iss: "https://auth.openai.com",
      sub: "mock-person",
      aud: client,
      iat: seconds(),
      exp: seconds() + 300,
      nonce: pending.params.get("nonce"),
      ...claims,
    }),
  ].join(".");
  return `${data}.${sign("RSA-SHA256", Buffer.from(data), privateKey).toString("base64url")}`;
}
function tokens(n: number) {
  return {
    access_token: `mock-access-${n}`,
    refresh_token: `mock-refresh-${n}`,
    expires_in: 60,
    token_type: "Bearer",
    scope,
  };
}
async function authorize() {
  const pending = store.begin(1455);
  endpoint.mockResolvedValueOnce({ ...tokens(1), id_token: jwt(pending) });
  return pending.complete(redirect(pending));
}

test("PKCE exchange uses the issued client, original loopback URI and one-time verifier; a restart preserves this host", async () => {
  const pending = store.begin(1455);
  const p = pending.params;
  expect(Object.fromEntries(p)).toMatchObject({
    client_id: "dynamic_agent_client",
    agent_name_hint: "REM — Regression Evolution Machine",
    response_type: "code",
    code_challenge_method: "S256",
    redirect_uri: callback,
    resource: "https://api.openai.com/v1",
    scope,
  });
  expect(p.has("code_verifier")).toBe(false);
  expect(p.get("ext_agent_host_id")).toMatch(/^urn:uuid:/);
  endpoint.mockResolvedValueOnce({ ...tokens(1), id_token: jwt(pending) });
  const result = await pending.complete(redirect(pending));
  expect(result).toEqual({
    mode: "SYNTHETIC",
    client,
    status: "AUTHORIZED",
    inference: "BLOCKED",
  });
  const form = endpoint.mock.calls[0]![0];
  const verifier = form.get("code_verifier")!;
  expect(verifier).toMatch(/^[\w-]{43}$/);
  expect(createHash("sha256").update(verifier).digest("base64url")).toBe(
    p.get("code_challenge"),
  );
  expect(Object.fromEntries(form)).toEqual({
    grant_type: "authorization_code",
    client_id: client,
    code: "mock-code",
    code_verifier: verifier,
    redirect_uri: callback,
    resource: p.get("resource"),
  });
  await expect(pending.complete(redirect(pending))).rejects.toThrow("consumed");
  store.close();
  store = mockAuthorization(root, publicKey, endpoint);
  expect(store.status(client)).toEqual(result);
  const next = store.begin(1456, client);
  expect(next.params.get("client_id")).toBe(client);
  expect(next.params.get("ext_agent_host_id")).toBe(p.get("ext_agent_host_id"));
  expect(next.params.has("agent_name_hint")).toBe(false);
  for (const k of ["nonce", "state", "code_challenge"])
    expect(next.params.get(k)).not.toBe(p.get(k));
  endpoint.mockResolvedValueOnce({ ...tokens(2), id_token: jwt(next) });
  expect(await next.complete(redirect(next, null))).toEqual(result);
});

test.each([
  "host",
  "scheme",
  "port",
  "path",
  "fragment",
  "duplicate",
  "state",
  "code",
  "client",
  "bootstrap",
  "nonfixture",
])("bad callback %s never reaches the exchange", async (field) => {
  const pending = store.begin(1455);
  const url = redirect(pending);
  const bad: Record<string, string> = {
    host: url.replace("127.0.0.1", "localhost"),
    scheme: url.replace("http:", "https:"),
    port: url.replace("1455", "1555"),
    path: url.replace("/auth/", "/other/../auth/"),
    fragment: url + "#",
    duplicate: url + "&state=x",
    state: url.replace("state=", "state=bad"),
    code: url.replace("code=", "wrong="),
    client: redirect(pending, null),
    bootstrap: redirect(pending, "dynamic_agent_client"),
    nonfixture: url.replace("mock-code", "untrusted"),
  };
  await expect(pending.complete(bad[field]!)).rejects.toThrow();
  await expect(pending.complete(url)).rejects.toThrow("consumed");
  expect(endpoint).not.toHaveBeenCalled();
});

test("denial checks state first, cannot exchange a mixed response, and attempts expire", async () => {
  expect(() => store.begin(65536)).toThrow("port");
  const a = store.begin(1455);
  await expect(
    a.complete(`${callback}?error=access_denied&state=bad`),
  ).rejects.toThrow("state");
  const b = store.begin(1455);
  await expect(
    b.complete(redirect(b) + "&error=access_denied"),
  ).rejects.toThrow("denied");
  const c = store.begin(1455);
  vi.advanceTimersByTime(300000);
  await expect(c.complete(redirect(c))).rejects.toThrow("expired");
  expect(endpoint).not.toHaveBeenCalled();
});

test.each([
  { iss: "other" },
  { aud: "other" },
  { azp: "other" },
  { nonce: "other" },
  { nonce: undefined },
  { sub: "" },
  { exp: 0 },
  { iat: 1e10 },
  { nbf: 1e10 },
])("reject signed but invalid claims %#", async (change) => {
  const p = store.begin(1455);
  endpoint.mockResolvedValueOnce({ ...tokens(1), id_token: jwt(p, change) });
  await expect(p.complete(redirect(p))).rejects.toThrow("Invalid mock token");
  expect(() => store.status(client)).toThrow("Unknown");
});

test("reject forged signatures, malformed tokens, unknown keys, algorithm changes and invalid token metadata without leaking input", async () => {
  for (const kind of [
    "signature",
    "malformed",
    "key",
    "algorithm",
    "expired",
    "type",
  ]) {
    const p = store.begin(1455);
    const header =
      kind === "key"
        ? { kid: "wrong" }
        : kind === "algorithm"
          ? { alg: "none" }
          : {};
    let id = jwt(p, {}, header);
    if (kind === "signature")
      id = id.slice(0, id.lastIndexOf(".") + 1) + "AAAA";
    if (kind === "malformed") id = "PRIVATE_FIXTURE";
    endpoint.mockResolvedValueOnce({
      ...tokens(1),
      id_token: id,
      expires_in: kind === "expired" ? 0 : 60,
      token_type: kind === "type" ? "Basic" : "Bearer",
    });
    await expect(p.complete(redirect(p))).rejects.toThrow(
      /^Invalid mock token response$/,
    );
  }
});

test.each([
  undefined,
  "openid profile email offline_access resource.invoke",
  scope + ".other",
])(
  "only token-response scopes count, never callback scopes %#",
  async (granted) => {
    const p = store.begin(1455);
    endpoint.mockResolvedValueOnce({
      ...tokens(1),
      scope: granted,
      id_token: jwt(p),
    });
    expect(
      await p.complete(redirect(p) + `&scope=${encodeURIComponent(scope)}`),
    ).toMatchObject({ status: "PLAN_DISABLED", inference: "BLOCKED" });
    await expect(store.refresh(client)).rejects.toThrow("sign-in");
    expect(store.begin(1455, client).params.get("scope")).toBe(scope);
  },
);

test("a different client, subject or stale callback cannot replace the selected grant", async () => {
  const original = await authorize();
  const mismatch = store.begin(1455, client);
  await expect(
    mismatch.complete(redirect(mismatch, "oaiapp_mock_other")),
  ).rejects.toThrow("callback");
  const switched = store.begin(1455, client);
  endpoint.mockResolvedValueOnce({
    ...tokens(2),
    id_token: jwt(switched, { sub: "mock-switch" }),
  });
  await expect(switched.complete(redirect(switched))).rejects.toThrow(
    "refused",
  );
  expect(store.status(client)).toEqual(original);
  const a = store.begin(1455, client);
  const b = store.begin(1456, client);
  endpoint
    .mockResolvedValueOnce({ ...tokens(3), id_token: jwt(a) })
    .mockResolvedValueOnce({ ...tokens(4), id_token: jwt(b) });
  await a.complete(redirect(a));
  await expect(b.complete(redirect(b))).rejects.toThrow("Stale");
});

test("only one connection may rotate an expired token and the next exchange uses the durable replacement", async () => {
  const original = await authorize();
  expect(await store.refresh(client)).toEqual(original);
  vi.advanceTimersByTime(60_000);
  expect(store.status(client).status).toBe("EXPIRED");
  const second = mockAuthorization(root, publicKey, endpoint);
  try {
    let release!: (response: unknown) => void;
    endpoint.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const pending = store.refresh(client);
    expect(second.status(client).status).toBe("UNCERTAIN");
    await expect(second.refresh(client)).rejects.toThrow("sign-in");
    expect(endpoint).toHaveBeenCalledTimes(2);
    expect(Object.fromEntries(endpoint.mock.calls[1]![0])).toEqual({
      grant_type: "refresh_token",
      client_id: client,
      refresh_token: "mock-refresh-1",
      resource: "https://api.openai.com/v1",
    });
    release(tokens(2));
    expect(await pending).toEqual(original);
    vi.advanceTimersByTime(60_000);
    endpoint.mockResolvedValueOnce(tokens(3));
    expect(await second.refresh(client)).toEqual(original);
    expect(endpoint.mock.calls[2]![0].get("refresh_token")).toBe(
      "mock-refresh-2",
    );
  } finally {
    second.close();
  }
});

test("refresh that loses the plan grant disables the registration until fresh consent", async () => {
  await authorize();
  vi.advanceTimersByTime(60_000);
  endpoint.mockResolvedValueOnce({
    ...tokens(2),
    scope: "openid profile email",
  });
  expect(await store.refresh(client)).toMatchObject({
    status: "PLAN_DISABLED",
    inference: "BLOCKED",
  });
  await expect(store.refresh(client)).rejects.toThrow("sign-in");
  const consent = store.begin(1455, client);
  endpoint.mockResolvedValueOnce({ ...tokens(3), id_token: jwt(consent) });
  expect(await consent.complete(redirect(consent, null))).toMatchObject({
    status: "AUTHORIZED",
    inference: "BLOCKED",
  });
});

test.each(["reuse", "identity", "signature"])(
  "invalid replacement (%s) cannot reactivate a rotating credential",
  async (reason) => {
    const original = store.begin(1455);
    endpoint.mockResolvedValueOnce({ ...tokens(1), id_token: jwt(original) });
    await original.complete(redirect(original));
    vi.advanceTimersByTime(60_000);
    const id =
      reason === "identity"
        ? jwt(original, { sub: "mock-other" })
        : jwt(original);
    endpoint.mockResolvedValueOnce({
      ...tokens(reason === "reuse" ? 1 : 2),
      id_token: reason === "signature" ? id + "x" : id,
    });
    await expect(store.refresh(client)).rejects.toThrow("Invalid mock token");
    expect(store.status(client).status).toBe("UNCERTAIN");
    await expect(store.refresh(client)).rejects.toThrow("sign-in");
  },
);

test("separate registrations for the same subject never share rotating credentials", async () => {
  await authorize();
  const other = "oaiapp_mock_second";
  const attempt = store.begin(1456);
  endpoint.mockResolvedValueOnce({
    ...tokens(2),
    id_token: jwt(attempt, { aud: other }),
  });
  await attempt.complete(redirect(attempt, other));
  vi.advanceTimersByTime(60_000);
  endpoint.mockResolvedValueOnce({
    ...tokens(3),
    id_token: jwt(attempt, { aud: other, nonce: undefined }),
  });
  expect((await store.refresh(other)).status).toBe("AUTHORIZED");
  expect(endpoint.mock.calls[2]![0].get("refresh_token")).toBe(
    "mock-refresh-2",
  );
  expect(store.status(client).status).toBe("EXPIRED");
});

test.each(["invalid_grant", "refresh_token_expired", "access_denied"])(
  "%s blocks further rotation and retains the client for reauthorization",
  async (error) => {
    await authorize();
    vi.advanceTimersByTime(60000);
    endpoint.mockResolvedValueOnce({
      error,
      error_description: "PRIVATE_FIXTURE",
    });
    expect(await store.refresh(client)).toMatchObject({
      status: "REAUTHORIZE",
      inference: "BLOCKED",
    });
    await expect(store.refresh(client)).rejects.toThrow("sign-in");
    expect(store.begin(1455, client).params.get("client_id")).toEqual(client);
    expect(endpoint).toHaveBeenCalledTimes(2);
  },
);

test("an ambiguous refresh remains blocked after restart without exposing diagnostics or replaying the token", async () => {
  await authorize();
  vi.advanceTimersByTime(60000);
  endpoint.mockRejectedValueOnce(new Error("PRIVATE_FIXTURE"));
  await expect(store.refresh(client)).rejects.toThrow(
    /^Mock exchange unavailable$/,
  );
  store.close();
  store = mockAuthorization(root, publicKey, endpoint);
  expect(store.status(client).status).toBe("UNCERTAIN");
  await expect(store.refresh(client)).rejects.toThrow("sign-in");
  expect(endpoint).toHaveBeenCalledTimes(2);
});

test("owner-only private fixture store rejects permission drift, shared files and symlinks", async () => {
  await authorize();
  const dir = join(root, "mock-oauth");
  expect(statSync(dir).mode & 0o777).toBe(0o700);
  for (const file of readdirSync(dir))
    expect(statSync(join(dir, file)).mode & 0o777).toBe(0o600);
  const file = join(dir, "controller.sqlite");
  const alias = join(root, "alias");
  const open = () => mockAuthorization(root, publicKey, endpoint);
  chmodSync(file, 0o644);
  expect(open).toThrow("Private");
  chmodSync(file, 0o600);
  linkSync(file, alias);
  expect(open).toThrow("Unsafe state file");
  rmSync(alias);
  symlinkSync(root, alias);
  expect(() => mockAuthorization(alias, publicKey, endpoint)).toThrow(
    "without links",
  );
  chmodSync(dir, 0o755);
  expect(open).toThrow("private");
});
