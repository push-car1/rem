import { afterEach, expect, test, vi } from "vitest";
import { EventEmitter } from "node:events";
import { readlinkSync } from "node:fs";
import { PassThrough } from "node:stream";
import { isolate } from "../src/subscription-boundary.ts";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));
afterEach(() => {
  vi.useRealTimers();
  spawn.mockReset();
});

const host = Number(readlinkSync("/proc/self/ns/net").slice(5, -1));
const target = "https://api.openai.com/v1/responses";
function sandbox() {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const control = new PassThrough();
  const info = new PassThrough();
  const child = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    stdio: [stdin, stdout, null, control, info],
    exitCode: null,
    kill: vi.fn(),
  });
  spawn.mockReturnValueOnce(child);
  const pending = isolate();
  return { stdin, stdout, control, info, child, pending };
}

test.each([
  [host, host, target],
  [host + 1, host, target],
  [host + 1, host + 2, target],
  [host + 1, host + 1, "https://other.invalid/v1/responses"],
  [host + 1, host + 1, target + "\nCONNECT other.invalid:443"],
] as const)(
  "namespace and destination handshake rejects mismatch %# before credential release",
  async (reported, actual, address) => {
    const { stdin, control, info, child, pending } = sandbox();
    info.write(JSON.stringify({ "net-namespace": reported }));
    if (!control.destroyed) control.write(`net:[${actual}]\n${address}\n`);
    await expect(pending).rejects.toThrow("isolation unavailable");
    expect(child.kill).toHaveBeenCalledWith("SIGKILL");
    expect(stdin.readableLength).toBe(0);
  },
);

test("missing Bubblewrap reports the prerequisite without raw launcher details", async () => {
  const { child, pending, stdin } = sandbox();
  child.emit(
    "error",
    Object.assign(new Error("private detail"), { code: "ENOENT" }),
  );
  await expect(pending).rejects.toThrow(
    /^Provider isolation unavailable: \/usr\/bin\/bwrap not found$/,
  );
  expect(stdin.readableLength).toBe(0);
});

test.each([false, true])(
  "early exit distinguishes namespace setup from client startup (reported: %s)",
  async (reported) => {
    const { child, pending, info, stdin } = sandbox();
    if (reported) info.write(JSON.stringify({ "net-namespace": host + 1 }));
    child.emit("close", 1);
    await expect(pending).rejects.toThrow(
      reported ? "no client handshake" : "host policy",
    );
    expect(stdin.readableLength).toBe(0);
  },
);

test("a stalled namespace report fails closed", async () => {
  vi.useFakeTimers();
  const { stdin, child, pending } = sandbox();
  vi.advanceTimersByTime(5000);
  await expect(pending).rejects.toThrow("isolation unavailable");
  expect(child.kill).toHaveBeenCalledOnce();
  expect(stdin.readableLength).toBe(0);
});

test("matching split reports accept one private control message, never argv or env secrets", async () => {
  const { stdin, stdout, control, info, child, pending } = sandbox();
  control.write(`net:[${host + 1}]\nhttps:`);
  info.write('{"net-namespace":');
  info.write(`${host + 1}}`);
  control.write(target.slice(6) + "\n");
  const boundary = await pending;
  expect(spawn).toHaveBeenCalledWith("/usr/bin/bwrap", expect.any(Array), {
    cwd: "/",
    env: {},
    stdio: ["pipe", "pipe", "ignore", "pipe", "pipe"],
  });
  expect(stdin.readableLength).toBe(0);
  boundary.authorize("test-bearer", 12345);
  expect(JSON.stringify(spawn.mock.calls)).not.toContain("test-bearer");
  expect(JSON.parse(stdin.read().toString())).toEqual({
    bearer: "test-bearer",
    deadline: 12345,
  });
  expect(stdin.writableEnded).toBe(true);
  stdout.write("not a response");
  child.emit("close", 0);
  expect(await boundary.result).toBeNull();
  boundary.close();
});
