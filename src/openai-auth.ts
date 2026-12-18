import { createPublicKey } from "node:crypto";
import { request } from "node:https";
import { rootCertificates } from "node:tls";
import { issuer } from "./oauth.ts";
import { AuthFailure } from "./auth-error.ts";

const token = "/api/accounts/oauth/token";
const discovery = "/.well-known/openid-configuration";
const jwks = "/.well-known/jwks.json";

// No generic provider client: even the discovery document cannot change the
// TLS host, port, issuer or signing keys. Node HTTPS does not follow redirects.
function send(path: string, form?: URLSearchParams) {
  return new Promise<{ status: number; text: string }>((resolve, reject) => {
    const req = request(
      {
        hostname: "auth.openai.com",
        port: 443,
        path,
        method: form ? "POST" : "GET",
        agent: false,
        ca: [...rootCertificates],
        rejectUnauthorized: true,
        minVersion: "TLSv1.2",
        signal: AbortSignal.timeout(15_000),
        headers: form
          ? { "Content-Type": "application/x-www-form-urlencoded" }
          : {},
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("error", reject);
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > 128 * 1024) res.destroy(new Error("Response too large"));
          else chunks.push(chunk);
        });
        res.on("end", () => {
          if (!res.complete) return reject(new Error("Truncated response"));
          resolve({
            status: res.statusCode ?? 0,
            text: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    req.end(form?.toString());
  });
}

async function document(path: string, form?: URLSearchParams) {
  const { status, text } = await send(path, form);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    if (path === token && status === 200)
      throw new AuthFailure("TOKEN_RESPONSE_INVALID");
    throw new Error("Invalid OAuth document");
  }
  if (
    status !== 200 &&
    !(path === token && (status === 400 || status === 401) && "error" in data)
  )
    throw new Error("OAuth endpoint rejected request");
  return data as Record<string, unknown>;
}

export function tokenEndpoint(form: URLSearchParams) {
  return document(token, form);
}

export async function signingKey(kid: string) {
  const { keys } = await document(jwks);
  if (!Array.isArray(keys)) throw new AuthFailure("SIGNING_KEYS_UNAVAILABLE");
  const matches = keys.filter((k) => k?.kid === kid);
  if (!matches.length) throw new AuthFailure("SIGNING_KEY_NOT_FOUND");
  if (matches.length !== 1) throw new AuthFailure("SIGNING_KEY_AMBIGUOUS");
  const key = matches[0];
  if (
    key.kty !== "RSA" ||
    (key.use !== undefined && key.use !== "sig") ||
    (key.alg !== undefined && key.alg !== "RS256") ||
    typeof key.n !== "string" ||
    typeof key.e !== "string"
  )
    throw new AuthFailure("SIGNING_KEY_INVALID");
  try {
    const publicKey = createPublicKey({
      format: "jwk",
      key: { kty: "RSA", n: key.n, e: key.e },
    });
    // The native decoder may silently ignore non-base64url characters.
    const canonical = publicKey.export({ format: "jwk" });
    const details = publicKey.asymmetricKeyDetails;
    const exponent = details?.publicExponent;
    if (
      canonical.n === key.n &&
      canonical.e === key.e &&
      (details?.modulusLength ?? 0) >= 2048 &&
      exponent !== undefined &&
      exponent >= 3n &&
      exponent <= 2147483647n &&
      exponent % 2n === 1n
    )
      return publicKey;
  } catch {
    // Do not propagate key import or export details.
  }
  throw new AuthFailure("SIGNING_KEY_INVALID");
}

export async function revoke(client: string, refresh: string) {
  const config = await document(discovery);
  if (
    config.issuer !== issuer ||
    typeof config.revocation_endpoint !== "string"
  )
    throw new Error("Invalid discovery");
  const url = new URL(config.revocation_endpoint);
  if (
    url.origin !== issuer ||
    url.href !== issuer + url.pathname ||
    !/^\/[A-Za-z0-9_/-]+$/.test(url.pathname) ||
    url.pathname.startsWith("//")
  )
    throw new Error("Invalid revocation endpoint");
  const { status, text } = await send(
    url.pathname,
    new URLSearchParams({
      client_id: client,
      token: refresh,
      token_type_hint: "refresh_token",
    }),
  );
  return status === 200 && text === "";
}
