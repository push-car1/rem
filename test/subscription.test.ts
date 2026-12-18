import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger } from "../src/limits.ts";
import { openState } from "../src/state.ts";
import {
  reserveSubscriptionProof,
  subscriptionPolicy,
  syntheticGrant,
  type MockProofResponse,
} from "../src/subscription.ts";

function completed(requestId: string): MockProofResponse {
  return {
    mode: "SYNTHETIC",
    requestId,
    provider: "openai",
    model: "rem-mock-only",
    event: "response.completed",
    answer: "REM_OAUTH_PROOF_OK",
    billing: "INCLUDED_ALLOWANCE_ONLY",
    physicalRequests: 1,
    retries: 0,
    toolCalls: 0,
    fallback: false,
    creditsUsed: 0,
    additionalMicros: 0,
  };
}
let root: string;
let db: DatabaseSync;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rem-subscription-"));
  db = openState(root);
});
afterEach(() => {
  vi.restoreAllMocks();
  if (db.isOpen) db.close();
  rmSync(root, { recursive: true });
});

function row() {
  return db.prepare("SELECT * FROM subscription_proof").get();
}
function mockProof() {
  new Ledger(db, { micros: 0 });
  return reserveSubscriptionProof(db, syntheticGrant);
}

test("default and production deny subscription dispatch even with mock authorization", () => {
  expect(subscriptionPolicy).toMatchObject({
    inference: "BLOCKED",
    maxAdditionalUsd: 0,
    requests: 1,
    retries: 0,
    fallback: false,
  });
  expect(Object.isFrozen(syntheticGrant)).toBe(true);
  const ledger = new Ledger(db);
  expect(() => reserveSubscriptionProof(db)).toThrow("disabled");
  expect(() => reserveSubscriptionProof(db, syntheticGrant)).toThrow(
    "simulation",
  );
  expect(() =>
    ledger.reserve({
      kind: "repair",
      shift: "x",
      task: "proof",
      requests: 1,
      maxMicros: 0,
    }),
  ).toThrow("Disabled");
  expect(
    db
      .prepare("SELECT name FROM sqlite_schema WHERE name='subscription_proof'")
      .get(),
  ).toBeUndefined();
  expect(db.prepare("SELECT * FROM attempts").all()).toEqual([]);
});

test("a grant cannot opt into live, paid, fallback, extra requests or relaxed limits", () => {
  new Ledger(db, { micros: 0 });
  for (const change of [
    { mode: "LIVE" },
    { inference: "ENABLED" },
    { consent: false },
    { consent: undefined },
    { creditsAllowed: true },
    { autoReload: true },
    { provider: "alternate" },
    { billing: "API" },
    { fallback: true },
    { requests: 2 },
    { retries: 1 },
    { maxAdditionalUsd: 1 },
    { timeoutMs: 60001 },
    { arbitrary: "not permitted" },
  ]) {
    const grant = { ...syntheticGrant, ...change } as typeof syntheticGrant;
    expect(() => reserveSubscriptionProof(db, grant)).toThrow("disabled");
  }
  expect(
    db
      .prepare("SELECT name FROM sqlite_schema WHERE name='subscription_proof'")
      .get(),
  ).toBeUndefined();
});

test("no positive budget or outstanding ledger work can fund a mock proof", () => {
  const other = new DatabaseSync(":memory:");
  try {
    new Ledger(other, { micros: 1 });
    expect(() => reserveSubscriptionProof(other, syntheticGrant)).toThrow(
      "zero-budget",
    );
  } finally {
    other.close();
  }
  const ledger = new Ledger(db, { micros: 0 });
  const { id } = ledger.reserve({
    kind: "diagnostic",
    shift: "test",
    task: "busy",
  });
  expect(() => reserveSubscriptionProof(db, syntheticGrant)).toThrow(
    "Reconcile",
  );
  ledger.finish(id, "uncertain");
  expect(() => reserveSubscriptionProof(db, syntheticGrant)).toThrow(
    "Reconcile",
  );
});

test("one immutable request, one durable acknowledgment, no raw prompt or output in evidence", () => {
  const proof = mockProof();
  const request = proof.request;
  expect(Object.isFrozen(request)).toBe(true);
  expect(request).toMatchObject({
    provider: "openai",
    mode: "SYNTHETIC",
    model: "rem-mock-only",
    store: false,
    stream: true,
    tools: false,
  });
  expect(request.input).toContain("REM_OAUTH_PROOF_OK");
  const before = row()!;
  expect(before).toMatchObject({
    request_id: request.requestId,
    reserved_requests: 1,
    status: "uncertain",
    evidence: null,
  });
  expect(proof.deadline - Number(before.started)).toBe(60000);
  const competing = openState(root);
  try {
    expect(() => reserveSubscriptionProof(competing, syntheticGrant)).toThrow(
      "Reconcile",
    );
  } finally {
    competing.close();
  }
  const wire = JSON.stringify(completed(request.requestId));
  const evidence = proof.acceptMockResponse(wire);
  expect(evidence).toMatchObject({
    mode: "SYNTHETIC",
    inference: "BLOCKED",
    physicalRequests: 1,
    additionalMicros: 0,
    creditsUsed: 0,
    retries: 0,
    toolCalls: 0,
    fallback: false,
  });
  expect(() => proof.acceptMockResponse(wire)).toThrow("consumed");
  db.close();
  db = openState(root);
  expect(row()).toEqual({
    ...before,
    status: "passed",
    evidence: JSON.stringify(evidence),
  });
  expect(JSON.stringify(row())).not.toContain("REM_OAUTH_PROOF_OK");
  expect(() => reserveSubscriptionProof(db, syntheticGrant)).toThrow(
    "completed",
  );
  expect(db.prepare("SELECT * FROM attempts").all()).toEqual([]);
});

test.each([
  { mode: "LIVE" },
  { provider: "alternate" },
  { model: "unapproved" },
  { requestId: "stale" },
  { event: "response.failed" },
  { event: "response.incomplete" },
  { event: "response.output_text.delta" },
  { answer: "REM_OAUTH_PROOF_OK\n" },
  { toolCalls: 1 },
  { physicalRequests: 2 },
  { physicalRequests: 0 },
  { billing: "API" },
  { creditsUsed: undefined },
  { creditsUsed: null },
  { additionalMicros: 1 },
  { creditsUsed: 1 },
  { retries: 1 },
  { fallback: true },
  { extra: "PRIVATE_FIXTURE" },
])(
  "rejects invalid terminal or accounting fields without replay %#",
  (change) => {
    const proof = mockProof();
    const good = completed(proof.request.requestId);
    const bad = JSON.stringify({ ...good, ...change });
    expect(() => proof.acceptMockResponse(bad)).toThrow(
      /^Unverified synthetic response$/,
    );
    expect(() => proof.acceptMockResponse(JSON.stringify(good))).toThrow(
      "consumed",
    );
    expect(row()).toMatchObject({ status: "uncertain", evidence: null });
    expect(JSON.stringify(row())).not.toContain("PRIVATE_FIXTURE");
    expect(() => mockProof()).toThrow("Reconcile");
  },
);

test.each([
  null,
  {},
  "[]",
  "null",
  '"PRIVATE_FIXTURE"{',
  "x".repeat(65537),
  "duplicate",
  "rounded",
])("rejects malformed, ambiguous or unbounded wire data %#", (input) => {
  const proof = mockProof();
  const good = JSON.stringify(completed(proof.request.requestId));
  let raw: unknown = input;
  if (input === "duplicate") raw = `{"fallback":true,${good.slice(1)}`;
  if (input === "rounded")
    raw = good.replace('"additionalMicros":0', '"additionalMicros":1e-999');
  expect(() => proof.acceptMockResponse(raw)).toThrow(
    /^Unverified synthetic response$/,
  );
  expect(row()).toMatchObject({ status: "uncertain", evidence: null });
});

test("a shorter configured deadline is binding even for a valid acknowledgment", () => {
  new Ledger(db, { micros: 0, caps: { codingMs: 100 } });
  const proof = reserveSubscriptionProof(db, syntheticGrant);
  expect(proof.deadline - Number(row()!.started)).toBe(100);
  vi.spyOn(Date, "now").mockReturnValue(proof.deadline);
  expect(() =>
    proof.acceptMockResponse(
      JSON.stringify(completed(proof.request.requestId)),
    ),
  ).toThrow("deadline");
  expect(row()).toMatchObject({ status: "uncertain", evidence: null });
  expect(() => reserveSubscriptionProof(db, syntheticGrant)).toThrow(
    "Reconcile",
  );
});

test("authorization is rechecked before committing sanitized evidence", () => {
  const proof = mockProof();
  db.exec("UPDATE policy SET simulated=0");
  expect(() =>
    proof.acceptMockResponse(
      JSON.stringify(completed(proof.request.requestId)),
    ),
  ).toThrow("simulation");
  expect(row()).toMatchObject({ status: "uncertain", evidence: null });
});

test("an altered reservation cannot accept a valid response", () => {
  const proof = mockProof();
  db.exec("UPDATE subscription_proof SET deadline=deadline+1");
  expect(() =>
    proof.acceptMockResponse(
      JSON.stringify(completed(proof.request.requestId)),
    ),
  ).toThrow("Lost subscription reservation");
  expect(row()).toMatchObject({ status: "uncertain", evidence: null });
});

test("SIGKILL after reservation leaves one unknown outcome across restart and expiry", () => {
  db.close();
  const child = spawnSync(process.execPath, ["--input-type=module", "-"], {
    cwd: root,
    env: { HOME: root, PATH: "/usr/bin:/bin" },
    timeout: 5000,
    encoding: "utf8",
    input: `
      import { openState } from "${new URL("../src/state.ts", import.meta.url).href}";
      import { Ledger } from "${new URL("../src/limits.ts", import.meta.url).href}";
      import { reserveSubscriptionProof, syntheticGrant } from "${new URL("../src/subscription.ts", import.meta.url).href}";
      const db = openState(".");
      new Ledger(db,{micros:0});
      reserveSubscriptionProof(db,syntheticGrant);
      process.kill(process.pid,"SIGKILL");
    `,
  });
  expect(child.error).toBeUndefined();
  expect(child.signal, child.stderr).toBe("SIGKILL");
  db = openState(root);
  const saved = row()!;
  expect(saved).toMatchObject({
    status: "uncertain",
    reserved_requests: 1,
    evidence: null,
  });
  vi.spyOn(Date, "now").mockReturnValue(Number(saved.deadline) + 1);
  expect(() => mockProof()).toThrow("Reconcile");
  expect(row()).toEqual(saved);
});
