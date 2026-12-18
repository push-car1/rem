import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { inspectProof, proofInputs } from "../src/proof-evidence.ts";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { sha256 } from "../src/archivist.ts";
import { openState } from "../src/state.ts";
import { trial } from "../src/trial.ts";
import { exportTrial } from "../src/trial-receipt.ts";
import { workerResult } from "./trial-fixture.ts";

const worker = vi.hoisted(() => vi.fn());
vi.mock("../src/archivist.ts", async (original) => {
  const { archiveFixture } = await import("./trial-fixture.ts");
  return archiveFixture(await original<typeof import("../src/archivist.ts")>());
});
vi.mock("../src/target.ts", () => ({
  harnessHash: "fixture-harness",
  prepareTarget: () => ({ run: worker }),
}));
const cwd = process.cwd();
const child = resolve("test/trial-interrupt.ts");
let root: string;
let db: ReturnType<typeof openState>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rem-trial-"));
  process.chdir(root);
  worker.mockReset().mockImplementation(workerResult);
});
afterEach(() => {
  if (db?.isOpen) db.close();
  process.chdir(cwd);
  rmSync(root, { recursive: true });
});

function interrupt(stop: string) {
  if (db?.isOpen) db.close();
  const result = spawnSync(
    process.execPath,
    ["--experimental-test-module-mocks", child, stop],
    {
      cwd: root,
      env: { PATH: "/usr/bin:/bin", HOME: root },
      timeout: 15000,
      encoding: "utf8",
    },
  );
  expect(result.error).toBeUndefined();
  expect(result.signal, result.stderr).toBe("SIGKILL");
  db = openState();
}

const steps = () =>
  db.prepare("SELECT * FROM dream_steps ORDER BY rowid").all();
const observations = () =>
  db.prepare("SELECT * FROM observations ORDER BY rowid").all();

test("six real Omega stages produce a sealed preventive receipt and a read-only cache hit", async () => {
  db = openState();
  const { receipt, cached } = await trial(db);
  expect(cached).toBe(false);
  expect(receipt).toMatchObject({
    decision: "PREVENTIVE_REGRESSION",
    testIntegrity: { verified: true },
    repair: {
      method: "HISTORICAL_UPSTREAM_ADAPTATION",
      inference: "BLOCKED",
      tirionSession: "NOT_RUN",
    },
    quality: { gate: "NOT_VERIFIED" },
    publication: "BLOCKED",
    merged: false,
  });
  expect(receipt.workflow.checkpoints).toHaveLength(7);
  expect(receipt.reproduction.evidence).toHaveLength(15);
  expect(
    receipt.reproduction.evidence.filter(
      (t) => t.stage === "candidate" && t.verdict === "PASS",
    ),
  ).toHaveLength(6);
  const file = exportTrial(receipt);
  expect(JSON.parse(readFileSync(`${file}.json`, "utf8"))).toEqual(receipt);
  expect(readFileSync(`${file}.md`, "utf8")).toContain("PREVENTIVE_REGRESSION");
  expect(sha256(readFileSync(`${file}.test.mjs`, "utf8"))).toBe(
    receipt.regression.sha256,
  );
  for (const suffix of ["json", "md", "test.mjs"])
    expect(statSync(`${file}.${suffix}`).mode & 0o777).toBe(0o600);
  const checkpoints = steps();
  db.close();
  db = openState();
  expect(await trial(db)).toEqual({ cached: true, receipt });
  expect(steps()).toEqual(checkpoints);
  expect(worker).toHaveBeenCalledTimes(15);
  const changed = structuredClone(receipt);
  changed.regression.source = "unverified";
  const payload = JSON.stringify(changed);
  db.prepare("UPDATE dreams SET receipt=?, hash=?").run(
    payload,
    sha256(payload),
  );
  await expect(trial(db)).rejects.toThrow("Incompatible trial receipt");
  db.exec("UPDATE dreams SET receipt='{}'");
  await expect(trial(db)).rejects.toThrow("Corrupt trial receipt");
});

test("the proof boundary kills only after acknowledgement 11 and validates the restored receipt and original prefix", async () => {
  const inputs = proofInputs();
  interrupt("proof");
  const before = inspectProof(inputs);
  expect(before.steps).toHaveLength(4);
  expect(before.observations).toHaveLength(11);
  expect(before.attempts.at(-1)).toMatchObject({
    task: "candidate-malformed-2",
    status: "passed",
  });
  const { receipt } = await trial(db);
  const base = exportTrial(receipt);
  expect(worker).toHaveBeenCalledTimes(4);
  const after = inspectProof(inputs, before);
  expect(after.run).not.toBe(before.run);
  expect(after.steps).toHaveLength(7);
  expect(after.evidence).toHaveLength(15);
  expect(() => inspectProof(inputs, { ...before, shift: "different" })).toThrow(
    "identity",
  );
  const altered = structuredClone(before);
  altered.steps[0]!.hash = "tampered";
  expect(() => inspectProof(inputs, altered)).toThrow("records changed");
  for (const suffix of ["md", "json", "test.mjs"]) {
    const name = `${base}.${suffix}`;
    const bytes = readFileSync(name);
    writeFileSync(name, Buffer.alloc(bytes.length));
    expect(() => inspectProof(inputs, before)).toThrow("artifact mismatch");
    writeFileSync(name, bytes);
  }
  db.exec("UPDATE attempts SET status='uncertain' WHERE id=15");
  expect(() => inspectProof(inputs, before)).toThrow("evidence mismatch");
}, 20000);

test("SIGKILL mid-Experimenter and mid-Guardian resumes the same trial without repeating effects", async () => {
  interrupt("effect-4");
  const first = observations();
  const initial = steps();
  expect(first).toHaveLength(4);
  expect(initial).toHaveLength(2);
  const identity = db.prepare("SELECT shift,started FROM dreams").get();
  interrupt("effect-11");
  const prior = observations();
  const prefix = steps();
  expect(prior).toHaveLength(11);
  expect(prior.slice(0, 4)).toEqual(first);
  expect(prefix.slice(0, 2)).toEqual(initial);
  expect(prefix).toHaveLength(4);
  const { receipt, cached } = await trial(db);
  expect(cached).toBe(false);
  expect(receipt).toMatchObject({
    ...identity,
    decision: "PREVENTIVE_REGRESSION",
  });
  expect(worker).toHaveBeenCalledTimes(4);
  expect(observations().slice(0, 11)).toEqual(prior);
  expect(steps().slice(0, 4)).toEqual(prefix);
  expect(steps().map((s) => s.id)).toEqual(receipt.workflow.checkpoints);
  expect(new Set(steps().map((s) => s.run)).size).toBe(3);
  expect(db.prepare("SELECT count(*) n FROM attempts").get()?.n).toBe(15);
  expect(
    db
      .prepare(
        "SELECT count(*) n FROM attempts WHERE status='passed' AND attempt=1 AND used=0 AND requests=0",
      )
      .get()?.n,
  ).toBe(15);
  expect(await trial(db)).toEqual({ cached: true, receipt });
}, 30000);

test.each([
  [1, 15],
  [5, 0],
  [6, 0],
  [7, 0],
])(
  "recovery after checkpoint %i restores all completed stages and finalizes once",
  async (count, remaining) => {
    interrupt(`step-${count}`);
    const prefix = steps();
    const { receipt } = await trial(db);
    expect(steps().slice(0, count)).toEqual(prefix);
    expect(steps()).toHaveLength(7);
    expect(receipt.workflow.run).toBe(steps().at(-1)?.run);
    expect(receipt.decision).toBe("PREVENTIVE_REGRESSION");
    expect(worker).toHaveBeenCalledTimes(remaining);
    expect(await trial(db)).toEqual({ cached: true, receipt });
  },
  20000,
);

test.each(["running", "unacknowledged"])(
  "a %s experiment blocks recovery even if an observation was written",
  async (stop) => {
    interrupt(stop);
    const original = steps();
    expect(db.prepare("SELECT status FROM attempts").get()?.status).toBe(
      "running",
    );
    await expect(trial(db)).rejects.toThrow("Reconcile outstanding work");
    db.exec("UPDATE attempts SET status='uncertain'");
    await expect(trial(db)).rejects.toThrow("Reconcile outstanding work");
    expect(steps()).toEqual(original);
    expect(observations()).toHaveLength(stop === "running" ? 0 : 1);
    expect(worker).not.toHaveBeenCalled();
  },
  20000,
);

test("an unconfirmed worker stop remains uncertain, not a retryable product failure", async () => {
  db = openState();
  worker.mockReturnValueOnce({ signal: "SIGKILL", status: null, stdout: "" });
  await expect(trial(db)).rejects.toThrow("trial stopped");
  expect(db.prepare("SELECT status,used FROM attempts").all()).toEqual([
    { status: "uncertain", used: null },
  ]);
  await expect(trial(db)).rejects.toThrow("Reconcile outstanding work");
  expect(worker).toHaveBeenCalledTimes(1);
  expect(db.prepare("SELECT receipt FROM dreams").get()?.receipt).toBeNull();
});

test("corrupt history, rehashed incompatible frontiers, changed evidence and lost effects fail closed", async () => {
  interrupt("step-3");
  const [first, , last] = steps();
  const update = db.prepare(
    "UPDATE dream_steps SET payload=?,hash=? WHERE id=?",
  );
  update.run("{}", first!.hash!, first!.id!);
  await expect(trial(db)).rejects.toThrow("Corrupt trial checkpoint");
  update.run(first!.payload!, first!.hash!, first!.id!);
  const cp = JSON.parse(String(last!.payload));
  for (const change of [
    { nextNodeIds: ["Guardian"] },
    { state: { ...cp.state, input: { ...cp.state.input, shift: "another" } } },
    { phase: "finished" },
    { graphFingerprint: "different" },
  ]) {
    const changed = JSON.stringify({ ...cp, ...change });
    update.run(changed, sha256(changed), last!.id!);
    await expect(trial(db)).rejects.toThrow("Incompatible trial checkpoint");
  }
  update.run(last!.payload!, last!.hash!, last!.id!);
  db.prepare("UPDATE dream_steps SET run='other' WHERE id=?").run(last!.id!);
  await expect(trial(db)).rejects.toThrow("Broken trial checkpoint chain");
  db.prepare("UPDATE dream_steps SET run=? WHERE id=?").run(
    last!.run!,
    last!.id!,
  );
  const saved = observations().at(-1)!;
  const changed = JSON.stringify({
    ...JSON.parse(String(saved.payload)),
    verdict: "FAIL",
  });
  const edit = db.prepare(
    "UPDATE observations SET payload=?,hash=? WHERE task=?",
  );
  edit.run(changed, saved.hash!, saved.task!);
  await expect(trial(db)).rejects.toThrow("Corrupt observation");
  edit.run(changed, sha256(changed), saved.task!);
  await expect(trial(db)).rejects.toThrow("Broken trial observation chain");
  db.prepare("DELETE FROM observations WHERE task=?").run(saved.task!);
  await expect(trial(db)).rejects.toThrow("Broken trial observation chain");
  expect(worker).not.toHaveBeenCalled();
  expect(steps()).toHaveLength(3);
  expect(db.prepare("SELECT receipt FROM dreams").get()?.receipt).toBeNull();
}, 20000);

test("restoration does not reset the original trial deadline", async () => {
  interrupt("step-2");
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 180001);
  try {
    await expect(trial(db)).rejects.toThrow("Trial expired");
    expect(worker).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
  }
}, 20000);
