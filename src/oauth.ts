import { createHash, randomBytes, verify, type KeyObject } from "node:crypto";
import { AuthFailure } from "./auth-error.ts";

// Shared protocol only. Transport and signing-key trust are supplied separately.
export const issuer = "https://auth.openai.com";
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
export const requiredScope = scopes.join(" ");
const random = () => randomBytes(32).toString("base64url");
export const openAIProfile: Profile = {
  checkClient(value: unknown): asserts value is string {
    if (
      typeof value !== "string" ||
      !/^oaiapp_[A-Za-z0-9_-]{1,200}$/.test(value) ||
      value.startsWith("oaiapp_mock_")
    )
      throw new Error("Invalid issued client");
  },
  opaque(value: unknown): value is string {
    return typeof value === "string" && /^[\x21-\x7e]{1,16384}$/.test(value);
  },
};
export type Profile = {
  checkClient(client: unknown): asserts client is string;
  opaque(value: unknown): value is string;
};
export function challenge(
  host: string,
  port: number,
  selected?: string,
  profile: Profile = openAIProfile,
) {
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("Invalid loopback port");
  if (selected !== undefined) profile.checkClient(selected);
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
    scope: requiredScope,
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
      profile.checkClient(client);
      const code = query.get("code");
      if ((selected && selected !== client) || !profile.opaque(code))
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

export function refreshForm(
  client: string,
  token: string,
  profile: Profile = openAIProfile,
) {
  profile.checkClient(client);
  if (!profile.opaque(token)) throw new Error("Invalid refresh token");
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

function claims(
  part: string,
  profile: Profile,
  failure: "ID_TOKEN_HEADER_INVALID" | "ID_TOKEN_CLAIMS_INVALID",
) {
  try {
    const text = new TextDecoder("utf8", { fatal: true }).decode(decode(part));
    const values = object(JSON.parse(text));
    if (profile !== openAIProfile && JSON.stringify(values) !== text)
      throw new Error("Ambiguous fixture token");
    return values;
  } catch {
    throw new AuthFailure(failure);
  }
}

// OIDC NumericDates are seconds, including fractional seconds. Only issuance
// gets the five-second clock tolerance from OpenAI's verification examples.
const issuedAtSkewSeconds = 5;
function numericDate(value: unknown): value is number {
  return (
    typeof value === "number" && value >= 0 && value <= Number.MAX_SAFE_INTEGER
  );
}
function checkTimes(c: Record<string, unknown>) {
  const now = Date.now() / 1000;
  if (!numericDate(c.exp)) throw new AuthFailure("ID_TOKEN_EXPIRY_INVALID");
  if (c.exp <= now) throw new AuthFailure("ID_TOKEN_EXPIRED");
  if (!numericDate(c.iat) || c.iat >= c.exp)
    throw new AuthFailure("ID_TOKEN_IAT_INVALID");
  if (c.iat > now + issuedAtSkewSeconds)
    throw new AuthFailure("ID_TOKEN_IAT_FUTURE");
  if (c.nbf !== undefined) {
    if (!numericDate(c.nbf)) throw new AuthFailure("ID_TOKEN_NBF_INVALID");
    if (c.nbf > now) throw new AuthFailure("ID_TOKEN_NOT_YET_VALID");
  }
}

function checkAudience(c: Record<string, unknown>, client: string) {
  // The issued client is our sole trusted audience, in either OIDC encoding.
  const audience = Array.isArray(c.aud) ? c.aud : [c.aud];
  if (audience.length !== 1 || audience[0] !== client)
    throw new AuthFailure("ID_TOKEN_AUDIENCE_MISMATCH");
  if (c.azp !== undefined && c.azp !== client)
    throw new AuthFailure("ID_TOKEN_AZP_MISMATCH");
}

export type SigningKey = (kid: string) => Promise<KeyObject>;
// Never resolve a URL, key or algorithm supplied by the token itself.
async function verificationKey(
  h: Record<string, unknown>,
  resolveKey: SigningKey,
) {
  if (h.alg !== "RS256") throw new AuthFailure("ID_TOKEN_ALGORITHM_INVALID");
  if (typeof h.kid !== "string" || !h.kid.trim())
    throw new AuthFailure("ID_TOKEN_KID_INVALID");
  if (
    h.crit !== undefined ||
    h.b64 !== undefined ||
    h.jku !== undefined ||
    h.jwk !== undefined ||
    h.x5u !== undefined
  )
    throw new AuthFailure("ID_TOKEN_HEADER_INVALID");
  let key: KeyObject;
  try {
    key = await resolveKey(h.kid);
  } catch (error) {
    if (error instanceof AuthFailure) throw error;
    throw new AuthFailure("SIGNING_KEYS_UNAVAILABLE");
  }
  if (
    key.type !== "public" ||
    key.asymmetricKeyType !== "rsa" ||
    (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048
  )
    throw new AuthFailure("SIGNING_KEY_INVALID");
  return key;
}

async function signedClaims(
  jwt: string,
  resolveKey: SigningKey,
  profile: Profile,
) {
  const parts = jwt.split(".");
  if (parts.length !== 3 || parts.some((part) => !part))
    throw new AuthFailure("ID_TOKEN_MALFORMED");
  const [header, payload, signature] = parts as [string, string, string];
  const key = await verificationKey(
    claims(header, profile, "ID_TOKEN_HEADER_INVALID"),
    resolveKey,
  );
  let valid: boolean;
  try {
    valid = verify(
      "RSA-SHA256",
      Buffer.from(`${header}.${payload}`),
      key,
      decode(signature),
    );
  } catch {
    throw new AuthFailure("ID_TOKEN_SIGNATURE_INVALID");
  }
  if (!valid) throw new AuthFailure("ID_TOKEN_SIGNATURE_INVALID");
  return claims(payload, profile, "ID_TOKEN_CLAIMS_INVALID");
}

async function identity(
  jwt: string,
  resolveKey: SigningKey,
  client: string,
  nonce: string,
  refreshing: boolean,
  profile: Profile,
) {
  const c = await signedClaims(jwt, resolveKey, profile);
  if (c.iss !== issuer) throw new AuthFailure("ID_TOKEN_ISSUER_MISMATCH");
  checkAudience(c, client);
  if (!refreshing && c.nonce === undefined)
    throw new AuthFailure("ID_TOKEN_NONCE_MISSING");
  if (c.nonce !== undefined && c.nonce !== nonce)
    throw new AuthFailure("ID_TOKEN_NONCE_MISMATCH");
  checkTimes(c);
  // A subject is an OIDC identifier, not an OAuth bearer token. Never trim
  // or normalize the value used for account binding.
  if (
    typeof c.sub !== "string" ||
    !c.sub.trim() ||
    !/^[\x20-\x7e]{1,255}$/.test(c.sub) ||
    (profile !== openAIProfile && !profile.opaque(c.sub))
  )
    throw new AuthFailure("ID_TOKEN_SUBJECT_INVALID");
  if (c.sid !== undefined && (typeof c.sid !== "string" || !c.sid.trim()))
    throw new AuthFailure("ID_TOKEN_SESSION_INVALID");
  return c.sub;
}

export type TokenEndpoint = (form: URLSearchParams) => Promise<unknown>;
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
  profile: Profile,
  previous?: Credentials,
) {
  const {
    access_token: access,
    refresh_token: refresh,
    expires_in: ttl,
  } = result;
  if (
    result.token_type !== "Bearer" ||
    !profile.opaque(access) ||
    !profile.opaque(refresh) ||
    refresh === previous?.refresh ||
    typeof ttl !== "number" ||
    !Number.isSafeInteger(ttl) ||
    ttl <= 0 ||
    ttl > 86400
  )
    throw new AuthFailure("TOKEN_RESPONSE_INVALID");
  return { access, refresh, expires: Date.now() + ttl * 1000 };
}

async function response(
  endpoint: TokenEndpoint,
  form: URLSearchParams,
  profile: Profile,
) {
  let result;
  try {
    result = object(await endpoint(form));
  } catch (error) {
    if (profile !== openAIProfile) throw new Error("Mock exchange unavailable");
    if (error instanceof AuthFailure) throw error;
    throw new AuthFailure("TOKEN_EXCHANGE_FAILED");
  }
  if ("error" in result) {
    if (
      form.get("grant_type") === "authorization_code" &&
      result.error !== "invalid_grant"
    )
      throw new AuthFailure("TOKEN_EXCHANGE_FAILED");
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
    throw new AuthFailure("TOKEN_EXCHANGE_FAILED");
  }
  return result;
}

export async function exchange(
  profile: Profile,
  endpoint: TokenEndpoint,
  form: URLSearchParams,
  resolveKey: SigningKey,
  nonce: string,
  previous?: Credentials,
) {
  const client = form.get("client_id");
  profile.checkClient(client);
  const result = await response(endpoint, form, profile);
  if (!result) return { status: "REAUTHORIZE" } as const;
  try {
    const { scope } = result;
    const idToken =
      result.id_token === undefined ? previous?.idToken : result.id_token;
    if (typeof idToken !== "string" || idToken.length > 16384)
      throw new AuthFailure("ID_TOKEN_MALFORMED");
    // Refresh may omit a new ID token. Never treat an old hint as fresh proof.
    const subject =
      previous && result.id_token === undefined
        ? previous.subject
        : await identity(
            idToken,
            resolveKey,
            client,
            nonce,
            !!previous,
            profile,
          );
    if (previous && previous.subject !== subject)
      throw new AuthFailure("ACCOUNT_SUBJECT_MISMATCH");
    const granted = typeof scope === "string" ? scope.split(" ") : [];
    if (
      granted.length !== scopes.length ||
      !scopes.every((s) => granted.includes(s))
    )
      return { status: "PLAN_DISABLED", subject } as const;
    const tokens = responseTokens(result, profile, previous);
    const credentials: Credentials = {
      subject,
      nonce,
      idToken,
      ...tokens,
      scope: requiredScope,
    };
    return { status: "AUTHORIZED", subject, credentials } as const;
  } catch (error) {
    // Parser errors and endpoint diagnostics can contain token fragments.
    if (profile !== openAIProfile)
      throw new Error("Invalid mock token response");
    if (error instanceof AuthFailure) throw error;
    throw new AuthFailure("TOKEN_RESPONSE_INVALID");
  }
}
