import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import { createQaDirectory } from "./morning-qa-storage.ts";
import { directory } from "./paths.ts";
import type { Reading, Command } from "./stability-page.ts";
import {
  profileBytes,
  resources,
  type ProcessInfo,
  type Sample,
} from "./stability-resources.ts";

// Chrome's NUL-delimited DevTools pipe has no listening socket. Requests are
// serial, and the only page ever navigated to is our private synthetic file.
function channel(child: ChildProcess, fail: (reason: string) => void) {
  let loaded = false;
  const input = child.stdio[3] as Writable;
  const output = child.stdio[4] as Readable;
  let sequence = 0;
  let receive: ((value: object) => void) | undefined;
  let reading: Reading | undefined;
  let notify: (() => void) | undefined;
  let buffer = "";
  output.setEncoding("utf8");
  output.on("data", (data: string) => {
    buffer += data;
    let end;
    while ((end = buffer.indexOf("\0")) >= 0) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      try {
        const message = JSON.parse(line);
        if (message.id === sequence) receive?.(message);
        if (
          message.method === "Runtime.bindingCalled" &&
          message.params.name === "reportSample"
        ) {
          const value = JSON.parse(message.params.payload);
          if (value.error) fail(value.error);
          else {
            if (value.command === "ready") loaded = true;
            reading = value;
            notify?.();
          }
        }
        if (loaded && message.method === "Page.frameNavigated")
          fail("Unexpected navigation");
        if (
          [
            "Runtime.exceptionThrown",
            "Inspector.targetCrashed",
            "Target.targetCrashed",
          ].includes(message.method)
        )
          fail(message.method);
      } catch {
        fail("Invalid browser message");
      }
    }
  });
  input.on("error", () => fail("Browser pipe closed"));
  output.on("error", () => fail("Browser response lost"));
  async function request<T = object>(
    method: string,
    params: object = {},
    sessionId?: string,
  ): Promise<T> {
    if (receive) throw new Error("Concurrent browser commands");
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        receive = undefined;
        reject(new Error(`Timed out: ${method}`));
      }, 3000);
      receive = (reply: { result?: T; error?: object }) => {
        clearTimeout(timer);
        receive = undefined;
        if (reply.error || !reply.result)
          reject(new Error(`Browser command failed: ${method}`));
        else resolve(reply.result);
      };
      input.write(
        JSON.stringify({ id: ++sequence, method, params, sessionId }) + "\0",
      );
    });
  }
  async function take(command: string) {
    if (!reading)
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`Missing browser sample: ${command}`)),
          3000,
        );
        notify = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    notify = undefined;
    const sample = reading;
    reading = undefined;
    if (sample?.command !== command) throw new Error("Wrong browser sample");
    return sample;
  }
  return { request, take };
}

export type Browser = {
  identity: {
    pid: number;
    target: string;
    loader: string;
    document: string;
    version: string;
  };
  baseline: Reading;
  observe: (command: Command) => Promise<Reading>;
  measure: () => Promise<Sample>;
  capture: () => Promise<Buffer>;
  health: () => void;
  close: () => Promise<boolean>;
};

export class SessionFailure extends Error {}

export async function openBrowser(
  html: string,
  abort: AbortController,
): Promise<Browser> {
  const binary = [
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
  ].find(existsSync);
  if (!binary) throw new Error("Local Chrome or Chromium required");
  const root = createQaDirectory("layout");
  let child: ChildProcess | undefined;
  let closing = false;
  const fail = (message: string) => {
    if (!closing) abort.abort(new SessionFailure(message));
  };
  try {
    const profile = directory(join(root, "profile"), true);
    const page = join(root, "study.html");
    writeFileSync(page, html, { flag: "wx", mode: 0o600 });
    child = spawn(
      "/usr/bin/unshare",
      [
        "--map-current-user",
        "--net",
        binary,
        "--headless",
        "--remote-debugging-pipe",
        "--window-size=1440,900",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-sync",
        `--user-data-dir=${profile}`,
        "about:blank",
      ],
      {
        cwd: root,
        env: { HOME: root, TMPDIR: root, PATH: "/usr/bin:/bin" },
        detached: true,
        stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
      },
    );
    const processRef = child;
    const exited = new Promise<boolean>((resolve) => {
      processRef.once("error", () => {
        fail("Browser startup failed");
        resolve(false);
      });
      processRef.once("exit", (code) => {
        fail("Unexpected browser exit");
        resolve(code === 0);
      });
    });
    const { request, take } = channel(child, fail);
    const { product } = await request<{ product: string }>(
      "Browser.getVersion",
    );
    const { targetInfos } = await request<{
      targetInfos: { type: string; targetId: string; url: string }[];
    }>("Target.getTargets");
    const target = targetInfos.find(
      (t) => t.type === "page" && t.url === "about:blank",
    )?.targetId;
    if (!target) throw new Error("Fresh page unavailable");
    const { sessionId } = await request<{ sessionId: string }>(
      "Target.attachToTarget",
      { targetId: target, flatten: true },
    );
    const send = <T = object>(method: string, params: object = {}) =>
      request<T>(method, params, sessionId);
    await send("Page.enable");
    await send("Runtime.enable");
    await send("Runtime.addBinding", { name: "reportSample" });
    const url = pathToFileURL(page).href;
    const { loaderId } = await send<{ loaderId: string }>("Page.navigate", {
      url,
    });
    const baseline = await take("ready");
    const { root: doc } = await send<{
      root: { children: { nodeName: string; nodeId: number }[] };
    }>("DOM.getDocument");
    const element = doc.children.find((n) => n.nodeName === "HTML");
    if (!element || !loaderId || !baseline.id || !child.pid)
      throw new Error("Browser identity unavailable");
    const identity = {
      pid: child.pid,
      target,
      loader: loaderId,
      document: baseline.id,
      version: product,
    };
    const health = () => abort.signal.throwIfAborted();
    health();
    return {
      identity,
      baseline,
      health,
      async observe(command) {
        health();
        const { frameTree } = await send<{
          frameTree: { frame: { loaderId: string; url: string } };
        }>("Page.getFrameTree");
        if (
          frameTree.frame.loaderId !== loaderId ||
          frameTree.frame.url !== url
        )
          throw new SessionFailure("Document replaced");
        await send("DOM.setAttributeValue", {
          nodeId: element.nodeId,
          name: "data-step",
          value: command,
        });
        const sample = await take(command);
        health();
        if (sample.id !== identity.document)
          throw new SessionFailure("Session identity changed");
        return sample;
      },
      async capture() {
        const { data } = await send<{ data: string }>(
          "Page.captureScreenshot",
          { format: "png" },
        );
        return Buffer.from(data, "base64");
      },
      async measure() {
        health();
        const { processInfo } = await request<{ processInfo: ProcessInfo[] }>(
          "SystemInfo.getProcessInfo",
        );
        if (
          !processInfo.some(
            (p) => p.type === "browser" && p.id === identity.pid,
          )
        )
          throw new SessionFailure("Browser process changed");
        const atMs = performance.now();
        const totals = resources(processInfo);
        const heap = await send<{ usedSize: number }>(
          "Runtime.getHeapUsage",
        ).catch(() => null);
        const dom = await send<{ nodes: number }>(
          "Memory.getDOMCounters",
        ).catch(() => null);
        health();
        return {
          ...totals,
          atMs,
          profileBytes: profileBytes(profile),
          heapBytes: heap?.usedSize ?? null,
          domNodes: dom?.nodes ?? null,
        };
      },
      async close() {
        closing = true;
        const timer = setTimeout(() => terminate(processRef), 4000);
        try {
          if (processRef.exitCode === null && !processRef.signalCode)
            await request("Browser.close").catch(() => terminate(processRef));
          return await exited;
        } finally {
          clearTimeout(timer);
          rmSync(root, { recursive: true, force: true });
        }
      },
    };
  } catch (error) {
    closing = true;
    if (child) terminate(child);
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

function terminate(child: ChildProcess) {
  if (child.pid && child.exitCode === null && !child.signalCode) {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  }
}
