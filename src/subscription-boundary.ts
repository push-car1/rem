import { spawn } from "node:child_process";
import { readlinkSync } from "node:fs";
import type { Socket } from "node:net";
import { fileURLToPath } from "node:url";
import type { ProofResult } from "./subscription.ts";

// No host/port parsing, proxying arbitrary destinations or name resolution
// on behalf of the child. The supervisor independently fixes the TCP target.
const expected = Buffer.from("https://api.openai.com/v1/responses\n");
export function acceptsDestination(bytes: Buffer) {
  return bytes.equals(expected);
}

export function isolationArgs(hostNet: string) {
  const ext = import.meta.url.endsWith(".ts") ? ".ts" : ".js";
  const modules = [
    "subscription-client",
    "subscription-stream",
    "subscription",
    "state",
    "paths",
  ];
  return [
    "--unshare-user",
    "--unshare-net",
    "--unshare-pid",
    "--unshare-ipc",
    "--unshare-uts",
    "--disable-userns",
    "--assert-userns-disabled",
    "--cap-drop",
    "ALL",
    "--die-with-parent",
    "--new-session",
    "--clearenv",
    "--info-fd",
    "4",
    "--ro-bind",
    "/usr",
    "/usr",
    "--symlink",
    "usr/lib64",
    "/lib64",
    "--symlink",
    "usr/lib",
    "/lib",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    // setup-node can run from a tool cache outside /usr. Expose only the
    // current executable, not its parent directory or the runner's PATH.
    "--ro-bind",
    process.execPath,
    "/node",
    ...modules.flatMap((name) => [
      "--ro-bind",
      fileURLToPath(new URL(`./${name}${ext}`, import.meta.url)),
      `/proof/${name}${ext}`,
    ]),
    "--chdir",
    "/proof",
    "--remount-ro",
    "/",
    "--",
    "/node",
    `/proof/subscription-client${ext}`,
    hostNet,
  ];
}

export type Boundary = {
  net: string;
  channel: Socket;
  result: Promise<ProofResult | null>;
  authorize: (bearer: string, deadline: number) => void;
  close: () => void;
};

// No network or keyring access here. Bubblewrap and the confined client must
// independently report the same fresh kernel namespace before we unlock.
export async function isolate(): Promise<Boundary> {
  const hostNet = readlinkSync("/proc/self/ns/net");
  const child = spawn("/usr/bin/bwrap", isolationArgs(hostNet), {
    cwd: "/",
    env: {},
    stdio: ["pipe", "pipe", "ignore", "pipe", "pipe"],
  });
  const channel = child.stdio[3] as Socket;
  const info = child.stdio[4] as Socket;
  function close() {
    channel?.destroy();
    info?.destroy();
    if (child.exitCode === null && !child.killed) child.kill("SIGKILL");
  }
  child.stdin?.on("error", close);
  // Fixed startup diagnostics only. Never forward child output or exceptions.
  let diagnosis =
    "check Bubblewrap user/network namespace support and host policy";
  const result = new Promise<ProofResult | null>((resolve) => {
    let output = "";
    child.stdout?.on("error", close);
    child.stdout?.on("data", (chunk: Buffer) => {
      if (output.length + chunk.length > 1024) close();
      else output += chunk.toString("utf8");
    });
    child.once("error", (error: NodeJS.ErrnoException) => {
      diagnosis =
        error.code === "ENOENT"
          ? "/usr/bin/bwrap not found"
          : "cannot launch /usr/bin/bwrap";
      resolve(null);
    });
    child.once("close", (code) => {
      try {
        resolve(code === 0 ? JSON.parse(output) : null);
      } catch {
        resolve(null);
      }
    });
  });
  return new Promise<Boundary>((resolve, reject) => {
    const timer = setTimeout(fail, 5000);
    let ready = false;
    function fail() {
      if (ready) return;
      clearTimeout(timer);
      close();
      reject(new Error(`Provider isolation unavailable: ${diagnosis}`));
    }
    void result.then(fail);
    if (!channel || !info || !child.stdin || !child.stdout) return fail();
    let report = "";
    let net = "";
    let bytes = Buffer.alloc(0);
    function check() {
      if (!net) return;
      const prefix = Buffer.from(net + "\n");
      // Wait for both newline-delimited fields, not a particular URL length:
      // a shorter, complete destination is already a definitive rejection.
      const newline = bytes.indexOf(10);
      if (newline < 0 || bytes.indexOf(10, newline + 1) < 0) return;
      diagnosis = "namespace or destination mismatch";
      if (
        !bytes.subarray(0, prefix.length).equals(prefix) ||
        !acceptsDestination(bytes.subarray(prefix.length))
      )
        return fail();
      clearTimeout(timer);
      ready = true;
      channel.pause();
      channel.off("data", handshake);
      function authorize(bearer: string, deadline: number) {
        if (
          child.stdin!.writableEnded ||
          child.exitCode !== null ||
          !channel.writable
        )
          return close();
        child.stdin!.end(JSON.stringify({ bearer, deadline }));
      }
      resolve({ net, channel, result, close, authorize });
    }
    info.on("error", fail);
    info.on("data", (chunk: Buffer) => {
      if (report.length + chunk.length > 2048) return fail();
      report += chunk.toString("utf8");
      if (!report.trimEnd().endsWith("}")) return;
      try {
        diagnosis = "missing or invalid Bubblewrap net-namespace report";
        const id = JSON.parse(report)["net-namespace"];
        net = `net:[${id}]`;
        if (!Number.isSafeInteger(id) || id <= 0 || net === hostNet)
          return fail();
        diagnosis =
          "no client handshake; check sandboxed Node runtime and namespace restrictions";
        check();
      } catch {
        fail();
      }
    });
    channel.on("error", fail);
    function handshake(chunk: Buffer) {
      if (bytes.length + chunk.length > expected.length + 64) return fail();
      bytes = Buffer.concat([bytes, chunk]);
      check();
    }
    channel.on("data", handshake);
  });
}
