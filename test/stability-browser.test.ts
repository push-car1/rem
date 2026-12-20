import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBrowser, SessionFailure } from "../src/stability-browser.ts";

// A pipe transcript for exercising lifecycle/error paths without starting Chrome.
const fake = vi.hoisted(() => ({ spawn: vi.fn(), scratch: "" }));
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawn: fake.spawn,
}));
vi.mock("../src/morning-qa-storage.ts", () => ({
  createQaDirectory: () => fake.scratch,
}));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    existsSync: (file: string) =>
      file === "/usr/bin/chromium" || fs.existsSync(file),
  };
});
beforeEach(() => {
  fake.scratch = mkdtempSync(join(tmpdir(), "rem-pipe-unit-"));
});
afterEach(() => {
  fake.spawn.mockReset();
  rmSync(fake.scratch, { recursive: true, force: true });
});

function pipe() {
  const input = new PassThrough(),
    output = new PassThrough();
  const child = Object.assign(new EventEmitter(), {
    stdio: [null, null, null, input, output],
    pid: process.pid,
    exitCode: null as number | null,
    signalCode: null,
  });
  const send = (message: object) =>
    output.write(JSON.stringify(message) + "\0");
  const sample = (command: string) =>
    send({
      method: "Runtime.bindingCalled",
      params: {
        name: "reportSample",
        payload: JSON.stringify({ id: "document", command }),
      },
    });
  const replies: Record<string, object> = {
    "Browser.getVersion": { product: "unit" },
    "Target.getTargets": {
      targetInfos: [{ url: "about:blank", type: "page", targetId: "console" }],
    },
    "Target.attachToTarget": { sessionId: "session" },
    "Page.navigate": { loaderId: "initial" },
    "DOM.getDocument": {
      root: { children: [{ nodeName: "HTML", nodeId: 3 }] },
    },
    "Page.captureScreenshot": { data: Buffer.from("image").toString("base64") },
    "SystemInfo.getProcessInfo": {
      processInfo: [
        { id: process.pid, type: "browser", cpuTime: 0.2 },
        { id: process.pid, type: "renderer", cpuTime: 0.1 },
      ],
    },
    "Runtime.getHeapUsage": { usedSize: 50 },
    "Memory.getDOMCounters": { nodes: 24 },
  };
  input.on("data", (bytes) => {
    const { id, method, params } = JSON.parse(bytes.toString().slice(0, -1));
    if (method === "Page.navigate")
      replies["Page.getFrameTree"] = {
        frameTree: { frame: { url: params.url, loaderId: "initial" } },
      };
    send({ id, result: replies[method] ?? {} });
    if (method === "Page.navigate") sample("ready");
    if (method === "DOM.setAttributeValue") sample(params.value);
    if (method === "Browser.close") {
      child.exitCode = 0;
      child.emit("exit", 0);
    }
  });
  fake.spawn.mockReturnValue(child);
  return { send, child, replies };
}

test("session uses one private pipe and isolated profile; the same target must answer each command", async () => {
  const { child, replies } = pipe();
  const abort = new AbortController();
  const browser = await openBrowser("synthetic", abort);
  const [executable, args, options] = fake.spawn.mock.calls[0]!;
  expect(executable).toBe("/usr/bin/unshare");
  expect(args).toContain("--net");
  expect(args).toContain("--remote-debugging-pipe");
  expect(args).not.toContain("--no-sandbox");
  expect(options.env.HOME).toBe(fake.scratch);
  expect(readdirSync(fake.scratch).sort()).toEqual(["profile", "study.html"]);
  expect(statSync(join(fake.scratch, "study.html")).mode & 0o777).toBe(0o600);
  expect(browser.identity).toMatchObject({
    target: "console",
    document: "document",
    loader: "initial",
  });
  expect(await browser.observe("inspect")).toMatchObject({
    id: "document",
    command: "inspect",
  });
  expect(await browser.measure()).toMatchObject({
    heapBytes: 50,
    domNodes: 24,
  });
  expect((await browser.capture()).toString()).toBe("image");
  replies["Page.getFrameTree"] = {
    frameTree: { frame: { loaderId: "replaced" } },
  };
  await expect(browser.observe("inspect")).rejects.toThrow(SessionFailure);
  replies["SystemInfo.getProcessInfo"] = { processInfo: [] };
  await expect(browser.measure()).rejects.toThrow("process changed");
  expect(await browser.close()).toBe(true);
  expect(child.exitCode).toBe(0);
  expect(existsSync(fake.scratch)).toBe(false);
  expect(abort.signal.aborted).toBe(false);
  expect(fake.spawn).toHaveBeenCalledOnce();
});

test.each([
  "Page.frameNavigated",
  "Inspector.targetCrashed",
  "Runtime.exceptionThrown",
])("%s invalidates the session even while idle", async (method) => {
  const { send } = pipe();
  const abort = new AbortController();
  const browser = await openBrowser("synthetic", abort);
  send({ method });
  expect(browser.health).toThrow(SessionFailure);
  expect(await browser.close()).toBe(true);
  expect(existsSync(fake.scratch)).toBe(false);
});
