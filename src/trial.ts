import { AgentWorkflowRunner } from "@future-agi/omega-core/workflow";
import { graph, roles, trialJournal, verifiedJson } from "./trial-recovery.ts";
import type { DatabaseSync } from "node:sqlite";
import { archiveCase, blob, sha256, type HistoricalCase } from "./archivist.ts";
import { dream, type Variation } from "./dreamer.ts";
import {
  assess,
  guardEdit,
  revisions,
  seal,
  type Evidence,
  type Check,
  type Stage,
} from "./guardian.ts";
import { historicalProposal } from "./healer.ts";
import { Ledger } from "./limits.ts";
import { prepareTarget } from "./target.ts";
import { atomic } from "./state.ts";
import {
  makeTrialReceipt,
  type TrialReceipt,
  trialVersion,
} from "./trial-receipt.ts";

function execute(
  db: DatabaseSync,
  journal: ReturnType<typeof trialJournal>,
  v: Variation,
  deadline: number,
  ledger: Ledger,
) {
  let targets:
    | {
        historical: ReturnType<typeof prepareTarget>;
        snapshot: ReturnType<typeof prepareTarget>;
      }
    | undefined;
  const { shift } = journal.input;
  let index = 0;
  const immutable = seal(v);
  return (
    stage: Stage,
    check: Check,
    n: number,
    restoreOnly: boolean,
    candidate?: string,
  ): Evidence => {
    if (seal(v) !== immutable || Date.now() >= deadline)
      throw new Error("Trial expired or changed");
    const task = [stage, check, n].join("-");
    const revision = revisions[stage];
    const sourceHash = sha256(candidate ?? blob(revision, "markdownlint.js"));
    const row = journal.observations[index++];
    if (row) {
      const prior: Evidence = JSON.parse(String(row.payload));
      if (
        row.task !== task ||
        prior.revision !== revision ||
        prior.seal !== immutable ||
        prior.sourceHash !== sourceHash ||
        prior.check !== check ||
        prior.stage !== stage ||
        !db
          .prepare(
            "SELECT 1 FROM attempts WHERE shift=? AND task=? AND id=? AND status='passed' AND kind='experiment' AND defect=? AND used=0",
          )
          .get(shift, task, prior.attempt, v.fingerprint)
      )
        throw new Error("Unreconciled observation");
      return prior;
    }
    if (restoreOnly) throw new Error("Missing checkpoint observation");
    targets ??= { historical: prepareTarget(), snapshot: prepareTarget(true) };
    if (Date.now() >= deadline) throw new Error("Trial expired");
    const reservation = ledger.reserve({
      shift,
      task,
      kind: "experiment",
      defect: v.fingerprint,
    });
    const started = new Date().toISOString();
    let uncertain = true;
    try {
      const target =
        stage === "snapshot" ? targets.snapshot : targets.historical;
      const result = target.run(
        revision,
        true,
        Math.min(reservation.deadline, deadline),
        check,
        candidate,
      );
      uncertain = !!(result.error || result.signal);
      if (uncertain) throw new Error("Worker termination uncertain");
      const observation = {
        ...assess(check, result.status, result.stdout),
        stage,
        check,
        attempt: Number(reservation.id),
        revision,
        sourceHash,
        seal: immutable,
        started,
        ended: new Date().toISOString(),
      };
      // A crash or failed write before ledger completion must never turn an
      // already executed check into a retryable failure.
      uncertain = true;
      journal.observe(task, JSON.stringify(observation));
      ledger.finish(reservation.id, "passed");
      return observation;
    } catch (error) {
      ledger.finish(reservation.id, uncertain ? "uncertain" : "failed");
      throw error;
    }
  };
}

function propose(evidence: Evidence[]) {
  const parent = evidence.filter((t) => t.stage === "parent");
  const fix = evidence.filter((t) => t.stage === "fix");
  if (
    parent.length === 3 &&
    fix.length === 3 &&
    parent.every((t) => t.verdict === "FAIL") &&
    fix.every((t) => t.verdict === "PASS")
  )
    return historicalProposal(evidence);
}

function approve(
  history: HistoricalCase,
  proposal: ReturnType<typeof historicalProposal>,
) {
  return guardEdit(
    blob(history.origin.parent, "markdownlint.js"),
    history.origin.affected.find((f) => f.path === "markdownlint.js")!.before,
    proposal,
  );
}

function verifyEvidence(db: DatabaseSync, receipt: TrialReceipt) {
  const rows = db
    .prepare(
      `SELECT o.payload,o.hash,a.id FROM observations o
    JOIN attempts a ON a.shift=o.shift AND a.task=o.task
    WHERE o.shift=? AND a.status='passed' AND a.kind='experiment' AND a.defect=?
    ORDER BY o.rowid`,
    )
    .all(receipt.shift, receipt.discoveryId);
  const evidence = receipt.reproduction.evidence;
  if (
    rows.length !== evidence.length ||
    rows.some((row, i) => {
      const item = evidence[i]!;
      const payload = JSON.stringify(item);
      return (
        row.id !== item.attempt ||
        row.payload !== payload ||
        row.hash !== sha256(payload) ||
        item.seal !== receipt.testIntegrity.seal ||
        item.revision !== revisions[item.stage]
      );
    })
  )
    throw new Error("Inconsistent trial observations");
}

// Completed v1 trials predate the resume cursor. Validate the original receipt
// and its evidence without creating another run or appending a checkpoint.
export function cachedTrial(db: DatabaseSync, row: Record<string, unknown>) {
  const receipt = verifiedJson<TrialReceipt>(
    row.receipt,
    row.hash,
    "trial receipt",
  );
  const history = archiveCase();
  const variation = dream(history);
  const { shift, started, workflow } = receipt;
  const steps = db
    .prepare("SELECT * FROM dream_steps WHERE shift=? ORDER BY rowid")
    .all(shift);
  if (
    row.fingerprint !== variation.fingerprint ||
    receipt.discoveryId !== variation.fingerprint ||
    shift !== row.shift ||
    started !== row.started ||
    workflow.version !== trialVersion ||
    workflow.checkpoints.length !== roles.length + 1 ||
    steps.length !== workflow.checkpoints.length ||
    steps.some(
      (s, i) =>
        s.id !== workflow.checkpoints[i] ||
        typeof s.payload !== "string" ||
        sha256(s.payload) !== s.hash,
    ) ||
    steps.at(-1)?.run !== workflow.run
  )
    throw new Error("Incompatible trial receipt");
  verifyEvidence(db, receipt);
  const proposal = propose(receipt.reproduction.evidence);
  const expected = makeTrialReceipt(
    history,
    variation,
    receipt.reproduction.evidence,
    proposal ? approve(history, proposal).patch : undefined,
    { shift, started, run: workflow.run, checkpoints: workflow.checkpoints },
  );
  if (JSON.stringify({ ...expected, ended: receipt.ended }) !== row.receipt)
    throw new Error("Incompatible trial receipt");
  return { cached: true, receipt };
}

export async function trial(db: DatabaseSync) {
  const now = new Date().toISOString();
  db.exec(`CREATE TABLE IF NOT EXISTS dreams(fingerprint TEXT PRIMARY KEY,shift TEXT UNIQUE,started TEXT,receipt TEXT,hash TEXT) STRICT;
 CREATE TABLE IF NOT EXISTS observations(shift TEXT,task TEXT,payload TEXT,hash TEXT,PRIMARY KEY(shift,task)) STRICT;
 CREATE TABLE IF NOT EXISTS dream_steps(id TEXT PRIMARY KEY,shift TEXT,run TEXT,payload TEXT,hash TEXT) STRICT;`);
  const ledger = new Ledger(db);
  if (
    db
      .prepare("SELECT 1 FROM attempts WHERE status IN ('running','uncertain')")
      .get()
  )
    throw new Error("Reconcile outstanding work before trial recovery");
  const saved = db.prepare("SELECT * FROM dreams").all();
  if (saved.length > 1) throw new Error("Ambiguous trial history");
  const row = saved[0];
  if (row && row.receipt !== null) return cachedTrial(db, row);

  const journal = trialJournal(db, now);
  const { shift, started } = journal.input;
  const deadline = Date.parse(started) + 180000;
  if (!Number.isFinite(deadline) || started > now || Date.now() >= deadline)
    throw new Error("Trial expired or invalid start time");
  if (
    row &&
    (row.shift !== shift || row.started !== started || row.hash !== null)
  )
    throw new Error("Incompatible unfinished trial");
  const previous = journal.checkpoints.at(-1);
  if (
    !previous &&
    db
      .prepare("SELECT 1 FROM dream_steps UNION ALL SELECT 1 FROM observations")
      .get()
  )
    throw new Error("Missing trial checkpoint cursor");
  let history: HistoricalCase;
  let v: Variation;
  let check: ReturnType<typeof execute>;
  let proposal: ReturnType<typeof historicalProposal> | undefined;
  let patch: ReturnType<typeof guardEdit>["patch"] | undefined;
  const evidence: Evidence[] = [];
  let stage = "initialization";
  const runner = new AgentWorkflowRunner({
    journal: false,
    durability: "sync",
    maxConcurrency: 1,
    onCheckpoint(cp, context) {
      journal.append(cp, context.workflowRunId);
    },
  });
  // Omega restores workflow state, not controller closures. Reconstruct only
  // deterministic values and verified observations for already completed roles.
  function register(
    role: (typeof roles)[number],
    action: (restoreOnly: boolean) => void,
  ) {
    function materialize(restoreOnly: boolean) {
      action(restoreOnly);
      return sha256(JSON.stringify([history, v, evidence, proposal, patch]));
    }
    if (previous?.completedNodeIds.includes(role)) {
      const cp = journal.checkpoints[roles.indexOf(role)]!;
      const nodes = cp.state.nodes as Record<
        string,
        { content: { digest: string } }
      >;
      if (materialize(true) !== nodes[role]?.content.digest)
        throw new Error("Incompatible trial evidence");
    }
    runner.runtime.tools.register({
      name: role,
      description: role,
      inputSchema: { type: "object" },
      mutating: true,
      execute: async () => {
        stage = role;
        return { role, digest: materialize(false) };
      },
    });
  }
  register("Archivist", () => {
    history = archiveCase();
  });
  register("Dreamer", (restoreOnly) => {
    v = dream(history);
    if (row) {
      if (row.fingerprint !== v.fingerprint)
        throw new Error("Incompatible trial");
    } else if (restoreOnly) throw new Error("Missing trial identity");
    else
      db.prepare(
        "INSERT INTO dreams(fingerprint,shift,started) VALUES(?,?,?)",
      ).run(v.fingerprint, shift, started);
  });
  register("Experimenter", (restoreOnly) => {
    check = execute(db, journal, v, deadline, ledger);
    for (const source of ["parent", "fix", "snapshot"] as const) {
      evidence.push(
        check(source, "malformed", 1, restoreOnly),
        check(source, "malformed", 2, restoreOnly),
        check(source, "regression", 1, restoreOnly),
      );
    }
  });
  register("Healer", () => {
    proposal = propose(evidence);
  });
  register("Guardian", (restoreOnly) => {
    if (!proposal) return;
    const approved = approve(history, proposal);
    patch = approved.patch;
    for (const name of [
      "malformed",
      "malformed",
      "regression",
      "missing",
      "lint",
      "clean",
    ] as const) {
      const n =
        1 +
        evidence.filter((t) => t.stage === "candidate" && t.check === name)
          .length;
      evidence.push(check("candidate", name, n, restoreOnly, approved.source));
    }
  });
  register("Narrator", () => {
    if (evidence.some((t) => t.seal !== seal(v)))
      throw new Error("Changed regression test");
  });
  const input = { input: journal.input, sessionId: shift };
  const result = previous
    ? await runner.resume(graph, input, {
        checkpoint: previous,
        previousCheckpoints: [...journal.checkpoints],
        runId: journal.run,
      })
    : await runner.run(graph, input);
  if (result.status !== "succeeded")
    throw new Error(`${stage}: trial stopped; no verified outcome`);
  const checkpoints = journal.checkpoints.map((cp) => cp.id);
  if (checkpoints.length !== roles.length + 1 || !v! || !history!)
    throw new Error("Incomplete workflow");
  const record = makeTrialReceipt(history, v, evidence, patch, {
    shift,
    started,
    run: previous?.phase === "finished" ? journal.run : result.id,
    checkpoints,
  });
  const payload = JSON.stringify(record);
  atomic(db, () => {
    verifyEvidence(db, record);
    journal.complete();
    if (
      db
        .prepare(
          "UPDATE dreams SET receipt=?,hash=? WHERE fingerprint=? AND shift=? AND receipt IS NULL",
        )
        .run(payload, sha256(payload), v.fingerprint, shift).changes !== 1
    )
      throw new Error("Duplicate trial completion");
  });
  return { cached: false, receipt: record };
}
