import { expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { readlinkSync } from "node:fs";
import {
  acceptsDestination,
  isolate,
  isolationArgs,
} from "../src/subscription-boundary.ts";

const destination = "https://api.openai.com/v1/responses";
test("the exact Responses HTTPS destination is admitted", () => {
  expect(acceptsDestination(Buffer.from(destination + "\n"))).toBe(true);
});

test.each([
  "http://api.openai.com/v1/responses",
  "https://api.openai.com:8443/v1/responses",
  "https://api.openai.com/v1/chat/completions",
  "https://api.openai.com.evil.invalid/v1/responses",
  "https://api.openai.com@other.invalid/v1/responses",
  "https://other.invalid/v1/responses",
  "https://127.0.0.1/v1/responses",
  "https://[::1]/v1/responses",
  "https://169.254.169.254/v1/responses",
  destination + "?host=other.invalid",
  destination + "\n" + destination,
  "CONNECT other.invalid:443 HTTP/1.1",
])("the boundary rejects destination %s", (address) => {
  expect(acceptsDestination(Buffer.from(address + "\n"))).toBe(false);
});

test("the proof client has no host network, home, keyring, authorization modules or experiment mounts", () => {
  const args = isolationArgs("net:[1]");
  expect(args).toEqual(
    expect.arrayContaining([
      "--unshare-net",
      "--unshare-pid",
      "--disable-userns",
      "--assert-userns-disabled",
      "--cap-drop",
      "ALL",
      "--clearenv",
      "--die-with-parent",
      "--new-session",
    ]),
  );
  expect(args).not.toContain("--share-net");
  const mounts = args.flatMap((flag, i) =>
    flag === "--ro-bind" ? [args[i + 2]] : [],
  );
  expect(mounts).toEqual([
    "/usr",
    "/proof/subscription-client.ts",
    "/proof/subscription-stream.ts",
    "/proof/subscription.ts",
    "/proof/state.ts",
    "/proof/paths.ts",
  ]);
  expect(args).not.toContain("--bind");
  expect(args).not.toContain("--setenv");
});

// A locked-down CI runner may itself forbid user namespaces. Distinguish that
// case with a separate, minimal probe, never by ignoring an isolate() failure.
const supported =
  process.platform === "linux" &&
  spawnSync(
    "/usr/bin/bwrap",
    [
      "--unshare-user",
      "--unshare-net",
      "--disable-userns",
      "--assert-userns-disabled",
      "--ro-bind",
      "/usr",
      "/usr",
      "--symlink",
      "usr/lib64",
      "/lib64",
      "--symlink",
      "usr/lib",
      "/lib",
      "--",
      "/usr/bin/true",
    ],
    { env: {}, timeout: 5000, stdio: "ignore" },
  ).status === 0;

if (!supported) {
  test("an unavailable kernel boundary refuses the proof without fallback", async () => {
    await expect(isolate()).rejects.toThrow();
  }, 10000);
} else {
  test("real rootless namespace denies direct egress and sends only TLS over the inherited channel", async () => {
    // Never launch the live supervisor. The host side of the private channel
    // terminates here: no DNS, external TCP, real grants or proof ledger.
    const child = await isolate();
    try {
      expect(child.net).toMatch(/^net:\[\d+\]$/);
      expect(child.net).not.toBe(readlinkSync("/proc/self/ns/net"));
      const hello = once(child.channel, "data");
      child.channel.resume();
      child.authorize("offline-test-bearer", Date.now() + 4000);
      const [bytes] = await hello;
      expect(bytes[0]).toBe(22);
      expect(bytes.includes("api.openai.com")).toBe(true);
      expect(bytes.includes("offline-test-bearer")).toBe(false);
      // A plaintext peer must never see the HTTP request or trigger a retry.
      child.channel.end("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
      expect(await child.result).toEqual({
        outcome: "UNCERTAIN",
        httpStatus: null,
        dispatchAttempted: true,
        usage: null,
      });
    } finally {
      child.close();
    }
  }, 10000);
}
