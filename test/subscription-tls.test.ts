import { afterEach, expect, test, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { duplexPair } from "node:stream";
import { createSecureContext, TLSSocket } from "node:tls";
import { client } from "../src/subscription-client.ts";

// Only the trust roots are fixtures. Use Node's real HTTPS client, hostname
// verification, TLS and HTTP parser, with no IP sockets or persistent keys.
const roots = vi.hoisted(() => [] as string[]);
vi.mock("node:tls", async (original) => ({
  ...(await original<typeof import("node:tls")>()),
  rootCertificates: roots,
}));
afterEach(() => {
  roots.length = 0;
});

function fixture(name: string) {
  const pem = execFileSync(
    "/usr/bin/openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:P-256",
      "-noenc",
      "-config",
      "/dev/null",
      "-subj",
      `/CN=${name}`,
      "-addext",
      `subjectAltName=DNS:${name}`,
      "-days",
      "1",
      "-keyout",
      "-",
      "-out",
      "-",
    ],
    {
      cwd: "/",
      env: {},
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const cert = pem.slice(pem.indexOf("-----BEGIN CERTIFICATE-----"));
  return { cert, secureContext: createSecureContext({ key: pem, cert }) };
}

test.each([
  ["api.openai.com", true, true],
  ["other.invalid", true, false],
  ["api.openai.com", false, false],
] as const)(
  "offline peer %s with trusted=%s can receive the request only after TLS verification",
  async (name, trusted, allowed) => {
    const { cert, secureContext } = fixture(name);
    if (trusted) roots.push(cert);
    const [local, remote] = duplexPair();
    const server = new TLSSocket(remote, { isServer: true, secureContext });
    let received = "";
    server.on("error", () => {});
    server.on("data", (chunk) => {
      received += chunk;
      if (received.endsWith("}")) {
        server.end(
          "HTTP/1.1 307 Temporary Redirect\r\nLocation: https://other.invalid/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        );
      }
    });
    try {
      const result = await client(local, "offline-fixture", () => 3000);
      expect(result.outcome).toBe("UNCERTAIN");
      expect(result.httpStatus).toBe(allowed ? 307 : null);
      if (allowed) {
        expect(received).toMatch(/^POST \/v1\/responses HTTP\/1\.1\r\n/);
        expect(received).toContain("Host: api.openai.com\r\n");
        expect(received).toContain("Authorization: Bearer offline-fixture\r\n");
        expect(received.match(/POST /g)).toHaveLength(1);
      } else expect(received).toBe("");
    } finally {
      server.destroy();
      remote.destroy();
      local.destroy();
    }
  },
);
