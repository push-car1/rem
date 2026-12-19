import { createHash } from "node:crypto";
import { BlockList, connect, isIPv4 } from "node:net";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { requireTrustedSession } from "./auth.ts";
import { authStore } from "./auth-store.ts";
import { openAIProfile, requiredScope } from "./oauth.ts";
import { isolate, type Boundary } from "./subscription-boundary.ts";
import {
  checkProofAvailable,
  proofModel,
  reserveSupervisedProof,
  subscriptionPolicy,
  type ProofResult,
} from "./subscription.ts";

// Refuse DNS answers on local, special-use and non-unicast networks. The
// separate HTTPS client verifies the hostname even for public addresses.
const denied = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  denied.addSubnet(address, prefix);

async function approved() {
  requireTrustedSession();
  if (
    process.argv.length !== 4 ||
    process.argv[2] !== "--supervised" ||
    process.argv[3] !== "1" ||
    !process.stdin.isTTY ||
    !process.stdout.isTTY ||
    !process.stderr.isTTY
  )
    return false;
  const terminal = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  try {
    const answer = await terminal.question(
      `Account 1: ONE live ChatGPT plan request (${proofModel}), synthetic array-bound analysis, no tools or retries. $0 additional spending.\n` +
        "Verify REM plan access and limit, credit use OFF and auto-reload OFF in ChatGPT Settings → Usage. REM cannot check these settings. Verify the offline isolation check passed. If uncertain, stop.\n" +
        "To confirm and authorize, type CREDITS OFF RELOAD OFF APPROVE ONE: ",
    );
    return answer === "CREDITS OFF RELOAD OFF APPROVE ONE";
  } finally {
    terminal.close();
  }
}

function access() {
  const store = authStore("read-only");
  try {
    const account = store.select(1);
    openAIProfile.checkClient(account.client);
    if (
      account.status !== "AUTHORIZED" ||
      !account.expires ||
      account.expires <= Date.now() + subscriptionPolicy.timeoutMs
    )
      return;
    const saved = store.read(account);
    if (
      saved.scope !== requiredScope ||
      !openAIProfile.opaque(saved.access) ||
      /^sk-/i.test(saved.access) ||
      saved.access === saved.refresh ||
      saved.access === saved.idToken ||
      createHash("sha256").update(saved.subject).digest("hex") !==
        account.subject ||
      store.select(1).revision !== account.revision ||
      saved.expires <= Date.now() + subscriptionPolicy.timeoutMs
    )
      return;
    return saved.access;
  } finally {
    store.close();
  }
}

// Only the trusted supervisor can dial. No listener, proxy protocol, second
// address attempt or caller-supplied destination. Relay encrypted bytes only.
async function send(
  boundary: Boundary,
  bearer: string,
  remaining: () => number,
) {
  const timeout = remaining();
  const stopped: ProofResult = {
    outcome: "TIMEOUT",
    httpStatus: null,
    usage: null,
    dispatchAttempted: false,
  };
  if (timeout <= 0) return stopped;
  const peer = connect({
    host: "api.openai.com",
    port: 443,
    family: 4,
    autoSelectFamily: false,
    blockList: denied,
  });
  try {
    return await new Promise<ProofResult>((resolve) => {
      const timer = setTimeout(
        () => finish({ ...stopped, outcome: "TIMEOUT" }),
        timeout,
      );
      let done = false;
      function finish(result: ProofResult) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(result);
      }
      const fail = () => finish({ ...stopped, outcome: "UNCERTAIN" });
      peer.on("error", fail);
      boundary.channel.on("error", fail);
      void boundary.result.then((result) => {
        if (!result || !stopped.dispatchAttempted) return fail();
        finish(result);
      });
      peer.once("connect", () => {
        if (done) return;
        const left = remaining();
        if (left <= 0) return finish(stopped);
        if (
          peer.remotePort !== 443 ||
          !peer.remoteAddress ||
          !isIPv4(peer.remoteAddress) ||
          denied.check(peer.remoteAddress)
        )
          return fail();
        peer.pipe(boundary.channel).pipe(peer);
        stopped.dispatchAttempted = true;
        boundary.authorize(bearer, Date.now() + left);
      });
    });
  } finally {
    peer.destroy();
  }
}

async function main() {
  if (!(await approved())) throw new Error("Not approved");
  // Time spent opening the vault or waiting on SQLite counts against the proof.
  const started = Date.now();
  const monotonicStart = performance.now();
  checkProofAvailable();
  const boundary = await isolate().catch(() => null);
  if (!boundary) {
    console.error(
      "Proof blocked: rootless provider isolation unavailable. No request sent.",
    );
    process.exitCode = 1;
    return;
  }
  try {
    const bearer = access();
    if (!bearer) {
      console.error(
        "Proof blocked: account 1 requires a current authorized subscription grant. No request sent.",
      );
      process.exitCode = 1;
      return;
    }
    const slot = reserveSupervisedProof(started, monotonicStart);
    try {
      const result = await send(boundary, bearer, slot.remaining);
      const evidence = slot.finish(result);
      console.log(JSON.stringify(evidence));
      if (evidence.status !== "passed") process.exitCode = 1;
    } finally {
      slot.close();
    }
  } finally {
    boundary.close();
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    await main();
  } catch {
    console.error(
      "Supervised proof stopped. Check approval, account and private proof ledger. Do not retry or clear reservations.",
    );
    process.exitCode = 1;
  }
}
