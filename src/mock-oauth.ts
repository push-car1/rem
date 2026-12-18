import { createHash, randomBytes, verify, type KeyObject } from "node:crypto";

// Offline profile of OpenAI's open-source registration flow. These identifiers
// are never fetched. Only fixture codes, clients and keys are accepted.
const resource = "https://api.openai.com/v1";
const initial = "dynamic_agent_client";
const scopes = [
  "openid",
  "profile",
  "email",
  "offline_access",
  "resource.invoke",
  "chatgpt.tokens.use.direct",
];
const random = () => randomBytes(32).toString("base64url");
const fixture = (value: unknown): value is string =>
  typeof value === "string" && /^mock-[A-Za-z0-9_-]{1,256}$/.test(value);

export function checkClient(client: unknown): asserts client is string {
  if (
    typeof client !== "string" ||
    !/^oaiapp_mock_[A-Za-z0-9_-]{1,96}$/.test(client)
  )
    throw new Error("Invalid mock registration");
}

export function challenge(host: string, port: number, selected?: string) {
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("Invalid loopback port");
  if (selected !== undefined) checkClient(selected);
  const redirect = `http://127.0.0.1:${port}/auth/callback`;
  const state = random();
  const nonce = random();
  const verifier = random();
  const started = Date.now();
  const params = new URLSearchParams({
    client_id: selected ?? initial,
    ext_agent_host_id: host,
    response_type: "code",
    redirect_uri: redirect,
    resource,
    scope: scopes.join(" "),
    state,
    nonce,
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  });
  if (!selected)
    params.set("agent_name_hint", "REM — Regression Evolution Machine");
  let consumed = false;
  return {
    params,
    consume(callback: string) {
      if (consumed) throw new Error("Authorization attempt consumed");
      consumed = true;
      const elapsed = Date.now() - started;
      if (elapsed < 0 || elapsed >= 300_000)
        throw new Error("Authorization expired");
      // Compare the raw URI before parsing: no aliases, path normalization,
      // credentials, alternate port, fragments or ambiguous duplicate fields.
      if (
        typeof callback !== "string" ||
        callback.length > 8192 ||
        !callback.startsWith(redirect + "?") ||
        callback.includes("#")
      )
        throw new Error("Invalid callback URI");
      const query = new URLSearchParams(callback.slice(redirect.length + 1));
      if (
        query.size !== new Set(query.keys()).size ||
        query.get("state") !== state
      )
        throw new Error("Invalid callback state or duplicate field");
      if (query.has("error")) throw new Error("Authorization denied");
      const client = query.get("client_id") ?? selected;
      checkClient(client);
      const code = query.get("code");
      if ((selected && selected !== client) || !fixture(code))
        throw new Error("Invalid callback grant");
      return {
        client,
        nonce,
        form: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: client,
          code,
          code_verifier: verifier,
          redirect_uri: redirect,
          resource,
        }),
      };
    },
  };
}

export function refreshForm(client: string, token: string) {
  checkClient(client);
  if (!fixture(token)) throw new Error("Invalid mock refresh token");
  return new URLSearchParams({
    grant_type: "refresh_token",
    client_id: client,
    refresh_token: token,
    resource,
  });
}

function decode(value: string) {
  const bytes = Buffer.from(value, "base64url");
  if (!value || bytes.toString("base64url") !== value)
    throw new Error("Invalid token encoding");
  return bytes;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid token object");
  return value as Record<string, unknown>;
}

function claims(part: string) {
  const text = new TextDecoder("utf8", { fatal: true }).decode(decode(part));
  const values = object(JSON.parse(text));
  if (JSON.stringify(values) !== text)
    throw new Error("Ambiguous fixture token");
  return values;
}

// The mock issuer has one pinned RSA public key. Never resolve keys or
// algorithms from untrusted JWT URLs or embedded key material.
function identity(
  jwt: string,
  key: KeyObject,
  client: string,
  nonce: string,
  refreshing: boolean,
) {
  const parts = jwt.split(".");
  if (parts.length !== 3) throw new Error("Invalid ID token");
  const [header, payload, signature] = parts as [string, string, string];
  const h = claims(header);
  if (
    h.alg !== "RS256" ||
    h.kid !== "rem-fixture" ||
    h.crit !== undefined ||
    key.type !== "public" ||
    key.asymmetricKeyType !== "rsa" ||
    (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048 ||
    !verify(
      "RSA-SHA256",
      Buffer.from(`${header}.${payload}`),
      key,
      decode(signature),
    )
  )
    throw new Error("Invalid signature");
  const c = claims(payload);
  const now = Math.floor(Date.now() / 1000);
  if (
    c.iss !== "https://auth.openai.com" ||
    c.aud !== client ||
    (c.azp !== undefined && c.azp !== client) ||
    !fixture(c.sub) ||
    ((!refreshing || c.nonce !== undefined) && c.nonce !== nonce) ||
    typeof c.exp !== "number" ||
    !Number.isSafeInteger(c.exp) ||
    c.exp <= now ||
    typeof c.iat !== "number" ||
    !Number.isSafeInteger(c.iat) ||
    c.iat > now ||
    (c.nbf !== undefined &&
      (!Number.isSafeInteger(c.nbf) || Number(c.nbf) > now))
  )
    throw new Error("Invalid identity claims");
  return c.sub;
}

export type MockEndpoint = (form: URLSearchParams) => Promise<unknown>;
export type Credentials = {
  subject: string;
  nonce: string;
  idToken: string;
  access: string;
  refresh: string;
  scope: string;
  expires: number;
};

function responseTokens(
  result: Record<string, unknown>,
  previous?: Credentials,
) {
  const {
    access_token: access,
    refresh_token: refresh,
    expires_in: ttl,
  } = result;
  if (
    result.token_type !== "Bearer" ||
    !fixture(access) ||
    !fixture(refresh) ||
    refresh === previous?.refresh ||
    typeof ttl !== "number" ||
    !Number.isSafeInteger(ttl) ||
    ttl <= 0 ||
    ttl > 86400
  )
    throw new Error("Invalid token set");
  return { access, refresh, expires: Date.now() + ttl * 1000 };
}

async function response(endpoint: MockEndpoint, form: URLSearchParams) {
  let result;
  try {
    result = object(await endpoint(form));
  } catch {
    throw new Error("Mock exchange unavailable");
  }
  if ("error" in result) {
    if (
      [
        "invalid_grant",
        "invalid_refresh_token",
        "token_expired",
        "refresh_token_expired",
        "refresh_token_invalidated",
        "refresh_token_reused",
        "access_denied",
      ].includes(typeof result.error === "string" ? result.error : "")
    )
      return null;
    throw new Error("Mock exchange refused");
  }
  return result;
}

export async function exchangeMock(
  endpoint: MockEndpoint,
  form: URLSearchParams,
  key: KeyObject,
  nonce: string,
  previous?: Credentials,
) {
  const client = form.get("client_id");
  checkClient(client);
  const result = await response(endpoint, form);
  if (!result) return { status: "REAUTHORIZE" } as const;
  try {
    const { scope } = result;
    const tokens = responseTokens(result, previous);
    const idToken =
      result.id_token === undefined ? previous?.idToken : result.id_token;
    if (typeof idToken !== "string" || idToken.length > 16384)
      throw new Error("Missing ID token");
    // Refresh may omit a new ID token. Never treat an old hint as fresh proof.
    const subject =
      previous && result.id_token === undefined
        ? previous.subject
        : identity(idToken, key, client, nonce, !!previous);
    if (previous && previous.subject !== subject)
      throw new Error("Identity changed");
    const granted = typeof scope === "string" ? scope.split(" ") : [];
    if (
      granted.length !== scopes.length ||
      !scopes.every((s) => granted.includes(s))
    )
      return { status: "PLAN_DISABLED", subject } as const;
    const credentials: Credentials = {
      subject,
      nonce,
      idToken,
      ...tokens,
      scope: scopes.join(" "),
    };
    return { status: "AUTHORIZED", subject, credentials } as const;
  } catch {
    // Parser errors and endpoint diagnostics can contain token fragments.
    throw new Error("Invalid mock token response");
  }
}
