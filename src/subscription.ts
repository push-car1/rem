import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { atomic } from "./state.ts";

// No live grant, provider client, credentials or transport. This is independent
// of the disabled Tirion CLI contract and never authorizes monetary spending.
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

function reserve(db: DatabaseSync) {
  return atomic(db, () => {
    const timeout = simulationLimit(db);
    db.exec(`CREATE TABLE IF NOT EXISTS subscription_proof(
      id INTEGER PRIMARY KEY CHECK(id=1), request_id TEXT UNIQUE NOT NULL,
      started INTEGER NOT NULL, deadline INTEGER NOT NULL,
      reserved_requests INTEGER NOT NULL CHECK(reserved_requests=1),
      status TEXT NOT NULL CHECK(status IN ('uncertain','passed')),
      evidence TEXT,
      CHECK((status='passed') = (evidence IS NOT NULL))
    ) STRICT`);
    const previous = db.prepare("SELECT status FROM subscription_proof").get();
    if (previous)
      throw new Error(
        previous.status === "passed"
          ? "Proof already completed"
          : "Reconcile uncertain proof",
      );
    const requestId = randomUUID();
    const started = Date.now();
    const deadline = started + timeout;
    // Commit the single slot BEFORE exposing the request. A crash at any
    // subsequent point leaves it spent and uncertain, never eligible for retry.
    db.prepare(
      "INSERT INTO subscription_proof VALUES(1,?,?,?,1,'uncertain',NULL)",
    ).run(requestId, started, deadline);
    return { requestId, started, deadline };
  });
}

export function reserveSubscriptionProof(
  db: DatabaseSync,
  grant?: typeof syntheticGrant,
) {
  if (!isDeepStrictEqual(grant, syntheticGrant))
    throw new Error("Subscription inference disabled");
  const { requestId, started, deadline } = reserve(db);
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
