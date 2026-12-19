import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { userInfo } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { directory } from "./paths.ts";
import { atomic, openState } from "./state.ts";

// The default remains blocked. The isolated supervised command is the only
// live caller; neither these reservations nor the synthetic grant authorize it.
export const subscriptionPolicy = Object.freeze({
  inference: "BLOCKED",
  provider: "openai",
  billing: "INCLUDED_ALLOWANCE_ONLY",
  maxAdditionalUsd: 0,
  fallback: false,
  requests: 1,
  retries: 0,
  timeoutMs: 60_000,
  maxResponseBytes: 65_536,
} as const);

// A mock authorization is data, not a callback or a claim about a real account.
export const syntheticGrant = Object.freeze({
  mode: "SYNTHETIC",
  consent: true,
  creditsAllowed: false,
  autoReload: false,
  ...subscriptionPolicy,
} as const);

const route = {
  mode: syntheticGrant.mode,
  provider: subscriptionPolicy.provider,
  model: "rem-mock-only",
} as const;

const proof = Object.freeze({
  ...route,
  input: "Return exactly REM_OAUTH_PROOF_OK without formatting or tools.",
  tools: false,
  stream: true,
  store: false,
} as const);
export type MockProofRequest = typeof proof & { readonly requestId: string };

// A normalized mock terminal event plus independent synthetic accounting.
// Neither an acknowledgment alone nor a completed stream proves zero spend.
const accounting = {
  ...route,
  billing: subscriptionPolicy.billing,
  physicalRequests: subscriptionPolicy.requests,
  retries: subscriptionPolicy.retries,
  fallback: subscriptionPolicy.fallback,
  toolCalls: 0,
  creditsUsed: 0,
  additionalMicros: 0,
} as const;

export type MockProofResponse = typeof accounting & {
  requestId: string;
  event: "response.completed";
  answer: "REM_OAUTH_PROOF_OK";
};

function validateMock(requestId: string, raw: unknown) {
  const expected: MockProofResponse = {
    ...accounting,
    requestId,
    event: "response.completed",
    answer: "REM_OAUTH_PROOF_OK",
  };
  if (
    typeof raw !== "string" ||
    Buffer.byteLength(raw) > subscriptionPolicy.maxResponseBytes
  )
    return false;
  try {
    // The fixture protocol uses compact JSON. Round-tripping rejects duplicate
    // fields and numbers rounded to an allowed value, regardless of key order.
    const parsed: unknown = JSON.parse(raw);
    return (
      isDeepStrictEqual(parsed, expected) && JSON.stringify(parsed) === raw
    );
  } catch {
    // Never propagate parser diagnostics containing response fragments.
    return false;
  }
}

// Require a pre-existing, zero-budget simulation ledger. Never initialize
// or migrate a production ledger, even with an explicit synthetic grant.
function simulationLimit(db: DatabaseSync) {
  const policy = db
    .prepare("SELECT simulated,micros,caps FROM policy WHERE id=1")
    .get();
  if (policy?.simulated !== 1 || policy.micros !== 0)
    throw new Error("Requires zero-budget simulation");
  const { codingMs } = JSON.parse(String(policy.caps));
  if (!Number.isSafeInteger(codingMs) || codingMs < 1)
    throw new Error("Invalid simulation deadline");
  if (
    db
      .prepare("SELECT 1 FROM attempts WHERE status IN ('running','uncertain')")
      .get()
  )
    throw new Error("Reconcile outstanding work");
  return Math.min(codingMs, subscriptionPolicy.timeoutMs);
}

const proofTable = `CREATE TABLE IF NOT EXISTS subscription_proof(
      id INTEGER PRIMARY KEY CHECK(id=1), request_id TEXT UNIQUE NOT NULL,
      started INTEGER NOT NULL, deadline INTEGER NOT NULL,
      reserved_requests INTEGER NOT NULL CHECK(reserved_requests=1),
      status TEXT NOT NULL, evidence TEXT,`;

function reserve(db: DatabaseSync, mode: "simulation" | { started: number }) {
  return atomic(db, () => {
    const timeout =
      mode === "simulation"
        ? simulationLimit(db)
        : subscriptionPolicy.timeoutMs;
    if (mode === "simulation") {
      db.exec(
        proofTable +
          `CHECK(status IN ('uncertain','passed')),
        CHECK((status='passed') = (evidence IS NOT NULL))) STRICT`,
      );
    } else {
      db.exec(
        proofTable +
          `authorization TEXT NOT NULL,
        CHECK(status IN ('uncertain','passed','stopped')),
        CHECK(status='uncertain' OR evidence IS NOT NULL)) STRICT`,
      );
    }
    const previous = db.prepare("SELECT status FROM subscription_proof").get();
    if (previous)
      throw new Error(
        previous.status === "passed"
          ? "Proof already completed"
          : "Reconcile uncertain proof",
      );
    const requestId = randomUUID();
    const started = mode === "simulation" ? Date.now() : mode.started;
    const deadline = started + timeout;
    // Commit the single slot BEFORE exposing the request. A crash at any
    // subsequent point leaves it spent and uncertain, never eligible for retry.
    const inserted =
      mode === "simulation"
        ? db
            .prepare(
              "INSERT INTO subscription_proof VALUES(1,?,?,?,1,'uncertain',NULL)",
            )
            .run(requestId, started, deadline)
        : db
            .prepare(
              "INSERT INTO subscription_proof VALUES(1,?,?,?,1,'uncertain',NULL,?)",
            )
            .run(requestId, started, deadline, authorization);
    if (inserted.changes !== 1) throw new Error("Missing proof reservation");
    return { requestId, started, deadline };
  });
}

export const proofModel = "gpt-6.2-sol";
const outcomes = [
  "PASSED",
  "DENIED",
  "ALLOWANCE_EXHAUSTED",
  "RATE_LIMITED",
  "USAGE_UNAVAILABLE",
  "UNSUPPORTED",
  "FAILED",
  "INCOMPLETE",
  "OUTPUT_LIMIT",
  "ANSWER_MISMATCH",
  "TIMEOUT",
  "UNCERTAIN",
] as const;
export type ProofOutcome = (typeof outcomes)[number];
export type ProofResult = {
  outcome: ProofOutcome;
  httpStatus: number | null;
  dispatchAttempted: boolean;
  usage: { input: number; output: number; total: number } | null;
};

const supervised = Object.freeze({
  account: 1,
  mode: "SUPERVISED",
  provider: subscriptionPolicy.provider,
  model: proofModel,
  reservedRequests: subscriptionPolicy.requests,
  retries: subscriptionPolicy.retries,
  fallback: subscriptionPolicy.fallback,
  billing: subscriptionPolicy.billing,
  additionalUsdAuthorized: subscriptionPolicy.maxAdditionalUsd,
  creditControls: "OPERATOR_CONFIRMED",
  billingVerifiedByProvider: false,
  publication: "BLOCKED",
});
const authorization = JSON.stringify(supervised);

// Check before unlocking the keyring. The exclusive mkdir below closes the
// race between two simultaneous approvals, even before SQLite is initialized.
export function checkProofAvailable() {
  const root = join(
    directory(join(userInfo().homedir, ".rem-chatgpt")),
    "phase3",
  );
  if (lstatSync(root, { throwIfNoEntry: false }))
    throw new Error("Reconcile existing or uncertain proof");
  return root;
}

export function checkedUsage(input: unknown, output: unknown, total: unknown) {
  if (
    typeof input !== "number" ||
    typeof output !== "number" ||
    ![input, output, total].every(Number.isSafeInteger) ||
    input < 0 ||
    output < 0 ||
    total !== input + output
  )
    throw new Error("Invalid proof usage");
  return { input, output, total };
}

function checkedResult({
  outcome,
  httpStatus,
  dispatchAttempted,
  usage,
}: ProofResult) {
  if (
    !outcomes.includes(outcome) ||
    typeof dispatchAttempted !== "boolean" ||
    (httpStatus !== null &&
      (!dispatchAttempted ||
        !Number.isInteger(httpStatus) ||
        httpStatus < 100 ||
        httpStatus > 599)) ||
    (outcome === "PASSED" && httpStatus !== 200)
  )
    throw new Error("Invalid proof outcome");
  if (usage !== null && httpStatus !== 200)
    throw new Error("Unexpected proof usage");
  return {
    outcome,
    httpStatus,
    dispatchAttempted,
    usage:
      usage === null
        ? null
        : checkedUsage(usage.input, usage.output, usage.total),
  };
}

// One slot across checkouts, processes, sign-ins and restarts. Never use the
// worker ledger or authorization database for live proof writes.
export function reserveSupervisedProof(
  started = Date.now(),
  monotonicStart = performance.now(),
) {
  const root = checkProofAvailable();
  mkdirSync(root, { mode: 0o700 });
  const db = openState(root);
  try {
    const slot = reserve(db, { started });
    const until = monotonicStart + subscriptionPolicy.timeoutMs;
    function remaining() {
      const now = Date.now();
      return now < slot.started
        ? 0
        : Math.floor(Math.min(slot.deadline - now, until - performance.now()));
    }
    return {
      remaining,
      close: () => db.close(),
      finish(result: ProofResult) {
        const checked = checkedResult(result);
        return atomic(db, () => {
          const ended = Date.now();
          const outcome = remaining() <= 0 ? "TIMEOUT" : checked.outcome;
          const ambiguous = ["UNCERTAIN", "TIMEOUT", "OUTPUT_LIMIT"].includes(
            outcome,
          );
          let status = outcome === "PASSED" ? "passed" : "stopped";
          if (ambiguous) status = "uncertain";
          // Only local constants and numeric metadata. A completed response is
          // not independent evidence of provider-side billing or credits used.
          const evidence = {
            ...slot,
            ...supervised,
            ...checked,
            ended,
            status,
            outcome,
          };
          const saved = db
            .prepare(
              `UPDATE subscription_proof SET status=?,evidence=?
            WHERE id=1 AND status='uncertain' AND evidence IS NULL AND reserved_requests=1
            AND request_id=? AND started=? AND deadline=? AND authorization=?`,
            )
            .run(
              status,
              JSON.stringify(evidence),
              slot.requestId,
              slot.started,
              slot.deadline,
              authorization,
            );
          if (saved.changes !== 1)
            throw new Error("Lost subscription reservation");
          return evidence;
        });
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

export function reserveSubscriptionProof(
  db: DatabaseSync,
  grant?: typeof syntheticGrant,
) {
  if (!isDeepStrictEqual(grant, syntheticGrant))
    throw new Error("Subscription inference disabled");
  const { requestId, started, deadline } = reserve(db, "simulation");
  const request: MockProofRequest = Object.freeze({ ...proof, requestId });
  // Only this invocation can acknowledge its request, and only once. There
  // is deliberately no resume-by-ID, retry, or provider fallback operation.
  let consumed = false;
  return {
    request,
    deadline,
    acceptMockResponse(raw: unknown) {
      if (consumed) throw new Error("Proof response already consumed");
      consumed = true;
      if (!validateMock(requestId, raw))
        throw new Error("Unverified synthetic response");
      return atomic(db, () => {
        const limit = simulationLimit(db);
        const ended = Date.now();
        if (
          ended < started ||
          ended >= deadline ||
          deadline !== started + limit
        )
          throw new Error("Proof deadline");
        // Project only fixed, validated accounting fields and local metadata.
        const evidence = Object.freeze({
          ...accounting,
          requestId,
          started,
          ended,
          inference: subscriptionPolicy.inference,
        });
        const result = db
          .prepare(
            `UPDATE subscription_proof SET status='passed',evidence=?
          WHERE request_id=? AND status='uncertain' AND started=? AND deadline=?`,
          )
          .run(JSON.stringify(evidence), requestId, started, deadline);
        if (result.changes !== 1)
          throw new Error("Lost subscription reservation");
        return evidence;
      });
    },
  };
}
