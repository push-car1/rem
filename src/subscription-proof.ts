import { createHash } from "node:crypto";
import { request } from "node:https";
import type { IncomingMessage } from "node:http";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { rootCertificates } from "node:tls";
import { fileURLToPath } from "node:url";
import { requireTrustedSession } from "./auth.ts";
import { authStore } from "./auth-store.ts";
import { openAIProfile, requiredScope } from "./oauth.ts";
import { admission, proofStream } from "./subscription-stream.ts";
import {
  checkProofAvailable,
  proofModel,
  reserveSupervisedProof,
  subscriptionPolicy,
  type ProofOutcome,
  type ProofResult,
} from "./subscription.ts";

// No caller-supplied model, prompt, URL, bearer, tools or continuation.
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
        "Verify REM plan access and limit, credit use OFF and auto-reload OFF in ChatGPT Settings → Usage. REM cannot check these settings. Verify isolation and provider-only egress. If uncertain, stop.\n" +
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

// Single private dispatch site. No redirects, proxies, ambient API keys,
// catalog lookup, token refresh, SDK retries or alternate routes.
function send(bearer: string, remaining: () => number) {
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
    }
    if (timeout <= 0) return expired();
    const failed = () => finish(noUsage("UNCERTAIN"));
    try {
      const req = request(
        {
          hostname: "api.openai.com",
          port: 443,
          path: "/v1/responses",
          method: "POST",
          agent: false,
          ca: [...rootCertificates],
          rejectUnauthorized: true,
          minVersion: "TLSv1.2",
          signal: abort.signal,
          maxHeaderSize: 16384,
          headers: {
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

async function main() {
  if (!(await approved())) throw new Error("Not approved");
  // Time spent opening the vault or waiting on SQLite counts against the proof.
  const started = Date.now();
  const monotonicStart = performance.now();
  checkProofAvailable();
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
    const result = await send(bearer, slot.remaining);
    const evidence = slot.finish(result);
    console.log(JSON.stringify(evidence));
    if (evidence.status !== "passed") process.exitCode = 1;
  } finally {
    slot.close();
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
