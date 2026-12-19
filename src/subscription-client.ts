import { readFileSync, readlinkSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { request } from "node:https";
import { connect, rootCertificates } from "node:tls";
import { Socket } from "node:net";
import type { Duplex } from "node:stream";
import { networkInterfaces } from "node:os";
import { fileURLToPath } from "node:url";
import { admission, proofStream } from "./subscription-stream.ts";
import {
  proofModel,
  subscriptionPolicy,
  type ProofOutcome,
  type ProofResult,
} from "./subscription.ts";

// No DNS, Internet socket, agent or alternate transport. TLS terminates here,
// over the one private channel the supervisor connects to api.openai.com:443.
const body = JSON.stringify({
  model: proofModel,
  input: [
    {
      role: "user",
      content:
        "Synthetic regression: valid indices of a length-n array satisfy 0 <= i < n. A patch changed i < n to i <= n. At i = n, classify the regression. Reply with only OFF_BY_ONE or NO_REGRESSION.",
    },
  ],
  store: false,
  stream: true,
});

type Received = Pick<ProofResult, "outcome" | "usage">;
const noUsage = (outcome: ProofOutcome): Received => ({ outcome, usage: null });
async function receive(response: IncomingMessage): Promise<Received> {
  const status = response.statusCode ?? 0;
  const mime = response.headers["content-type"]
    ?.split(";")[0]
    ?.trim()
    .toLowerCase();
  if (
    status === 200 ? mime !== "text/event-stream" : status < 400 || status > 599
  )
    return noUsage("UNCERTAIN");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const stream = proofStream();
  let bytes = 0;
  let errorBody = "";
  for await (const chunk of response) {
    bytes += chunk.length;
    if (bytes > subscriptionPolicy.maxResponseBytes)
      return noUsage("OUTPUT_LIMIT");
    const content = decoder.decode(chunk, { stream: true });
    if (status !== 200) errorBody += content;
    else if (stream.push(content)) return noUsage("OUTPUT_LIMIT");
  }
  if (!response.complete) return noUsage("UNCERTAIN");
  decoder.decode(); // Reject a truncated final UTF-8 sequence.
  return status === 200
    ? stream.finish()
    : noUsage(admission(status, errorBody));
}

export function client(
  channel: Duplex,
  bearer: string,
  remaining: () => number,
) {
  return new Promise<ProofResult>((resolveResult) => {
    const timeout = remaining();
    let dispatchAttempted = false;
    let httpStatus: number | null = null;
    const abort = new AbortController();
    const expired = () => finish(noUsage("TIMEOUT"));
    const timer = setTimeout(expired, timeout);
    function finish(result: Received) {
      if (abort.signal.aborted) return;
      clearTimeout(timer);
      resolveResult({ ...result, httpStatus, dispatchAttempted });
      abort.abort();
      channel.destroy();
    }
    if (timeout <= 0) return expired();
    const failed = () => finish(noUsage("UNCERTAIN"));
    try {
      const tls = {
        host: "api.openai.com",
        servername: "api.openai.com",
        ca: [...rootCertificates],
        rejectUnauthorized: true,
        minVersion: "TLSv1.2" as const,
      };
      const req = request(
        {
          ...tls,
          hostname: tls.host,
          port: 443,
          path: "/v1/responses",
          method: "POST",
          // agent:false would create a fresh agent and bypass createConnection.
          createConnection: () => connect({ ...tls, socket: channel }),
          signal: abort.signal,
          maxHeaderSize: 16384,
          headers: {
            Host: tls.host,
            Connection: "close",
            Authorization: `Bearer ${bearer}`,
            "Content-Type": "application/json",
            Accept: "text/event-stream",
            "Content-Length": Buffer.byteLength(body),
          },
        },
        (response) => {
          httpStatus = response.statusCode ?? null;
          receive(response).then(finish, failed);
        },
      );
      req.on("error", failed);
      if (remaining() <= 0) return expired();
      dispatchAttempted = true;
      req.end(body);
    } catch {
      failed();
    }
  });
}

async function verifyNamespace() {
  const net = readlinkSync("/proc/self/ns/net");
  const status = readFileSync("/proc/self/status", "utf8");
  const interfaces = networkInterfaces();
  if (
    process.argv.length !== 3 ||
    !/^net:\[\d+\]$/.test(process.argv[2] ?? "") ||
    net === process.argv[2] ||
    !/^CapEff:\s+0+$/m.test(status) ||
    !/^NoNewPrivs:\s+1$/m.test(status) ||
    Object.keys(interfaces).join() !== "lo" ||
    !interfaces.lo?.every((entry) => entry.internal)
  )
    throw new Error("Unsafe namespace");
  // Probe only after verifying a different namespace with loopback alone.
  await new Promise<void>((resolve, reject) => {
    const probe = new Socket();
    probe.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENETUNREACH") resolve();
      else reject(error);
    });
    probe.connect(443, "192.0.2.1", () => {
      probe.destroy();
      reject(new Error("Unexpected route"));
    });
  });
  return net;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const net = await verifyNamespace();
    const channel = new Socket({ fd: 3, readable: true, writable: true });
    channel.write(net + "\nhttps://api.openai.com/v1/responses\n");
    let control = "";
    for await (const piece of process.stdin) {
      control += piece;
      if (control.length > 65536) throw new Error("Invalid control message");
    }
    const { bearer, deadline } = JSON.parse(control);
    if (
      typeof bearer !== "string" ||
      !/^[\x21-\x7e]{1,16384}$/.test(bearer) ||
      /^sk-/i.test(bearer) ||
      !Number.isSafeInteger(deadline) ||
      deadline > Date.now() + subscriptionPolicy.timeoutMs
    )
      throw new Error("Invalid control message");
    const result = await client(channel, bearer, () => deadline - Date.now());
    process.stdout.write(JSON.stringify(result));
  } catch {
    process.exitCode = 1;
  }
}
