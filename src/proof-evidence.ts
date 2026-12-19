import type { AgentWorkflowCheckpoint } from "@future-agi/omega-core/workflow";
import { DatabaseSync } from "node:sqlite";
import { archiveCase, blob, sha256 } from "./archivist.ts";
import { dream } from "./dreamer.ts";
import { guardEdit, revisions, seal, type Evidence } from "./guardian.ts";
import { historicalProposal } from "./healer.ts";
import { limits } from "./limits.ts";
import { readRegular } from "./paths.ts";
import { contract, validateStep, verifiedJson } from "./trial-recovery.ts";
import {
  makeTrialReceipt,
  trialMarkdown,
  trialVersion,
  type TrialReceipt,
} from "./trial-receipt.ts";

const tasks = [
  ...["parent", "fix", "snapshot", "candidate"].flatMap((stage) => [
    `${stage}-malformed-1`,
    `${stage}-malformed-2`,
    `${stage}-regression-1`,
  ]),
  "candidate-missing-1",
  "candidate-lint-1",
  "candidate-clean-1",
];
export const boundary = 11;

function requireMatch(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(reason);
}

// Wrapping just this disposable connection keeps the kill point out of REM's
// production CLI. Never stop on the earlier observation-only COMMIT.
export function armBoundary(db: DatabaseSync, interrupt: () => never) {
  const exec = db.exec.bind(db);
  db.exec = (sql: string) => {
    exec(sql);
    if (sql !== "COMMIT") return;
    const passed = db
      .prepare("SELECT count(*) n FROM attempts WHERE status='passed'")
      .get()!.n;
    if (passed !== boundary) return;
    const rows = db
      .prepare(
        `SELECT a.task,a.status,a.kind,a.attempt,o.task AS observed
      FROM attempts a LEFT JOIN observations o ON o.task=a.task AND o.shift=a.shift ORDER BY a.id`,
      )
      .all();
    requireMatch(
      !db.isTransaction &&
        rows.length === boundary &&
        rows.every(
          (r, i) =>
            r.task === tasks[i] &&
            r.observed === r.task &&
            r.kind === "experiment" &&
            r.attempt === 1 &&
            r.status === "passed",
        ) &&
        db.prepare("SELECT count(*) n FROM observations").get()!.n ===
          boundary &&
        db.prepare("SELECT count(*) n FROM dream_steps").get()!.n === 4,
      "Unsafe interruption boundary",
    );
    interrupt();
  };
}

export function proofInputs() {
  const history = archiveCase();
  const variation = dream(history);
  const sources = {
    parent: blob(revisions.parent, "markdownlint.js"),
    fix: blob(revisions.fix, "markdownlint.js"),
    snapshot: blob(revisions.snapshot, "markdownlint.js"),
  };
  return { history, variation, sources };
}
type Inputs = ReturnType<typeof proofInputs>;

function readEvidence(
  db: DatabaseSync,
  inputs: Inputs,
  final: boolean,
  artifacts = ".rem",
) {
  const count = final ? tasks.length : boundary;
  requireMatch(
    db.prepare("PRAGMA integrity_check").get()?.integrity_check === "ok" &&
      !db.prepare("PRAGMA foreign_key_check").get(),
    "Invalid proof database",
  );
  const policy = db.prepare("SELECT * FROM policy").get();
  requireMatch(
    policy?.simulated === 0 &&
      policy.micros === 0 &&
      policy.caps === JSON.stringify(limits),
    "Changed proof policy",
  );
  const dreams = db.prepare("SELECT * FROM dreams").all();
  const record = dreams[0];
  requireMatch(
    dreams.length === 1 &&
      record &&
      record.fingerprint === inputs.variation.fingerprint &&
      typeof record.shift === "string" &&
      !!record.shift &&
      typeof record.started === "string",
    "Invalid trial identity",
  );
  const { shift, started } = record;
  const attempts = db.prepare("SELECT * FROM attempts ORDER BY id").all();
  const observations = db
    .prepare("SELECT * FROM observations ORDER BY rowid")
    .all();
  requireMatch(
    attempts.length === count && observations.length === count,
    "Unexpected experiment count",
  );
  const testSeal = seal(inputs.variation);
  let effects = "";
  let lastEnd = Date.parse(started);
  const evidence = observations.map((row, i) => {
    const a = attempts[i]!;
    const t = verifiedJson<Evidence>(
      row.payload,
      row.hash,
      "proof observation",
    );
    requireMatch(
      a.id === t.attempt &&
        a.shift === shift &&
        a.task === tasks[i] &&
        a.attempt === 1 &&
        a.kind === "experiment" &&
        a.status === "passed" &&
        a.defect === record.fingerprint &&
        a.used === 0 &&
        a.reserved === 0 &&
        a.requests === 0 &&
        Number(a.deadline) === Number(a.started) + limits.experimentMs &&
        Number(a.started) >= lastEnd &&
        Date.parse(t.started) >= Number(a.started) &&
        Date.parse(t.ended) >= Date.parse(t.started) &&
        Date.parse(t.ended) <=
          Math.min(Number(a.deadline), Date.parse(started) + 180000) &&
        row.task === a.task &&
        row.shift === shift &&
        t.seal === testSeal &&
        tasks[i]!.slice(0, -2) === `${t.stage}-${t.check}` &&
        t.revision === revisions[t.stage] &&
        t.verdict === (i < 3 ? "FAIL" : "PASS"),
      "Experiment evidence mismatch",
    );
    lastEnd = Date.parse(t.ended);
    effects = sha256(effects + row.hash);
    return t;
  });
  const patch = guardEdit(
    inputs.sources.parent,
    inputs.history.origin.affected.find((f) => f.path === "markdownlint.js")!
      .before,
    historicalProposal(evidence),
  ).patch;
  for (const e of evidence)
    requireMatch(
      e.sourceHash ===
        (e.stage === "candidate"
          ? patch.afterHash
          : sha256(inputs.sources[e.stage])),
      "Source mismatch",
    );
  const steps = db.prepare("SELECT * FROM dream_steps ORDER BY rowid").all();
  requireMatch(steps.length === (final ? 7 : 4), "Unexpected checkpoint count");
  const firstRun = steps[0]!.run;
  const run = steps.at(-1)!.run;
  requireMatch(
    typeof firstRun === "string" &&
      firstRun &&
      typeof run === "string" &&
      run &&
      (!final || firstRun !== run),
    "Missing Omega run transition",
  );
  let head = "";
  let graphFingerprint: string | undefined;
  const checkpoints = steps.map((s, i) => {
    const cp = verifiedJson<AgentWorkflowCheckpoint>(
      s.payload,
      s.hash,
      "proof checkpoint",
    );
    validateStep(cp, i, { shift, started, contract, version: trialVersion });
    graphFingerprint ??= cp.graphFingerprint;
    requireMatch(
      s.id === cp.id &&
        s.shift === shift &&
        s.run === (i < 4 ? firstRun : run) &&
        cp.graphFingerprint === graphFingerprint,
      "Checkpoint lineage mismatch",
    );
    head = sha256(JSON.stringify([head, s.id, s.run, s.hash]));
    return cp.id;
  });
  const cursors = db.prepare("SELECT * FROM trial_progress").all();
  if (!final) {
    const c = cursors[0];
    requireMatch(
      cursors.length === 1 &&
        c?.shift === shift &&
        c.started === started &&
        c.head === head &&
        c.effects === effects &&
        record.receipt === null &&
        record.hash === null,
      "Invalid interruption cursor",
    );
  } else {
    requireMatch(!cursors.length, "Unfinished trial cursor");
    const receipt = verifiedJson<TrialReceipt>(
      record.receipt,
      record.hash,
      "final receipt",
    );
    const expected = makeTrialReceipt(
      inputs.history,
      inputs.variation,
      evidence,
      patch,
      { shift, started, run, checkpoints },
    );
    verifyReceipt(receipt, expected, record.receipt, artifacts);
  }
  return {
    shift,
    started,
    run,
    steps,
    attempts,
    observations,
    evidence,
    receiptHash: record.hash,
  };
}

function verifyReceipt(
  receipt: TrialReceipt,
  expected: TrialReceipt,
  payload: unknown,
  artifactRoot: string,
) {
  const end = Date.parse(receipt.ended);
  requireMatch(
    expected.decision === "PREVENTIVE_REGRESSION" &&
      expected.testIntegrity.verified &&
      receipt.repair.inference === "BLOCKED" &&
      receipt.publication === "BLOCKED" &&
      receipt.quality.gate === "NOT_VERIFIED" &&
      receipt.repair.tirionSession === "NOT_RUN" &&
      end >= Date.parse(expected.reproduction.evidence.at(-1)!.ended) &&
      end <= Date.parse(expected.started) + 180000 &&
      JSON.stringify({ ...expected, ended: receipt.ended }) === payload,
    "Invalid final Dream Receipt",
  );
  const artifacts = {
    json: JSON.stringify(receipt, null, 2) + "\n",
    md: trialMarkdown(receipt),
    "test.mjs": receipt.regression.source,
  };
  for (const [extension, text] of Object.entries(artifacts)) {
    const bytes = readRegular(
      `${artifactRoot}/dream-${expected.discoveryId}.${extension}`,
      (s) =>
        s.uid === process.getuid?.() &&
        (s.mode & 0o777) === 0o600 &&
        s.size === Buffer.byteLength(text),
    );
    requireMatch(bytes.equals(Buffer.from(text)), "Receipt artifact mismatch");
  }
}

export type ProofSnapshot = ReturnType<typeof readEvidence>;

// Also used on an immutable, quiescent snapshot by the morning report.
export function verifyRestoration(
  db: DatabaseSync,
  inputs: Inputs,
  prior: ProofSnapshot,
  artifacts: string,
) {
  const current = readEvidence(db, inputs, true, artifacts);
  requireMatch(
    current.shift === prior.shift &&
      current.started === prior.started &&
      current.run !== prior.run &&
      prior.run === current.steps[0]?.run &&
      prior.steps.length === 4 &&
      prior.attempts.length === boundary &&
      prior.observations.length === boundary &&
      prior.evidence.length === boundary &&
      prior.receiptHash === null,
    "Lost original trial identity",
  );
  for (const key of [
    "steps",
    "attempts",
    "observations",
    "evidence",
  ] as const) {
    requireMatch(
      JSON.stringify(current[key].slice(0, prior[key].length)) ===
        JSON.stringify(prior[key]),
      "Completed proof records changed",
    );
  }
  return current;
}

// Normal WAL-aware SQLite reads: a killed controller can leave committed pages
// outside the main database. Do not use immutable mode for disposable state.
export function inspectProof(inputs: Inputs, prior?: ProofSnapshot) {
  const db = new DatabaseSync(".rem/controller.sqlite", {
    readOnly: true,
    allowExtension: false,
  });
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;");
    return prior
      ? verifyRestoration(db, inputs, prior, ".rem")
      : readEvidence(db, inputs, false);
  } finally {
    db.close();
  }
}
