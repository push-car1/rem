import {
  AgentWorkflowRunner,
  type AgentWorkflow,
} from "@future-agi/omega-core/workflow";
import { randomUUID } from "node:crypto";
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

const roles = [
  "Archivist",
  "Dreamer",
  "Experimenter",
  "Healer",
  "Guardian",
  "Narrator",
] as const;
const graph: AgentWorkflow = {
  id: "rem-trial",
  name: "REM short trial",
  version: trialVersion,
  nodes: roles.map((id) => ({ id, kind: "tool", config: { tool: id } })),
  edges: roles
    .slice(1)
    .map((target, i) => ({ id: `to-${target}`, source: roles[i]!, target })),
};

function execute(
  db: DatabaseSync,
  shift: string,
  v: Variation,
  deadline: number,
) {
  const historical = prepareTarget();
  const current = prepareTarget(true);
  const ledger = new Ledger(db);
  const immutable = seal(v);
  return (
    stage: Stage,
    check: Check,
    n: number,
    candidate?: string,
  ): Evidence => {
    if (seal(v) !== immutable || Date.now() >= deadline)
      throw new Error("Trial expired or changed");
    const task = [stage, check, n].join("-");
    const revision = revisions[stage];
    const sourceHash = sha256(candidate ?? blob(revision, "markdownlint.js"));
    const saved = db
      .prepare("SELECT * FROM observations WHERE shift=? AND task=?")
      .get(shift, task);
    if (saved) {
      if (
        typeof saved.payload !== "string" ||
        sha256(saved.payload) !== saved.hash
      )
        throw new Error("Corrupt observation");
      const prior: Evidence = JSON.parse(saved.payload);
      if (
        prior.seal !== immutable ||
        prior.sourceHash !== sourceHash ||
        prior.check !== check ||
        prior.stage !== stage ||
        !db
          .prepare(
            "SELECT 1 FROM attempts WHERE shift=? AND task=? AND id=? AND status='passed'",
          )
          .get(shift, task, prior.attempt)
      )
        throw new Error("Unreconciled observation");
      return prior;
    }
    const reservation = ledger.reserve({
      shift,
      task,
      kind: "experiment",
      defect: v.fingerprint,
    });
    const started = new Date().toISOString();
    let uncertain = true;
    try {
      const target = stage === "snapshot" ? current : historical;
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
      const payload = JSON.stringify(observation);
      db.prepare("INSERT INTO observations VALUES(?,?,?,?)").run(
        shift,
        task,
        payload,
        sha256(payload),
      );
      ledger.finish(reservation.id, "passed");
      return observation;
    } catch (error) {
      ledger.finish(reservation.id, uncertain ? "uncertain" : "failed");
      throw error;
    }
  };
}

export async function trial(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS dreams(fingerprint TEXT PRIMARY KEY,shift TEXT UNIQUE,started TEXT,receipt TEXT,hash TEXT) STRICT;
 CREATE TABLE IF NOT EXISTS observations(shift TEXT,task TEXT,payload TEXT,hash TEXT,PRIMARY KEY(shift,task)) STRICT;
 CREATE TABLE IF NOT EXISTS dream_steps(id TEXT PRIMARY KEY,shift TEXT,run TEXT,payload TEXT,hash TEXT) STRICT;`);
  const started = new Date().toISOString();
  const deadline = Date.now() + 180000;
  let shift = randomUUID() as string;
  let history: HistoricalCase;
  let v: Variation;
  let check: ReturnType<typeof execute>;
  let proposal: ReturnType<typeof historicalProposal> | undefined;
  let patch: ReturnType<typeof guardEdit>["patch"] | undefined;
  let cached: TrialReceipt | undefined;
  const evidence: Evidence[] = [];
  const checkpoints: string[] = [];
  let stage = "initialization";
  const runner = new AgentWorkflowRunner({
    journal: false,
    durability: "sync",
    maxConcurrency: 1,
    onCheckpoint(cp, context) {
      if (cached) return;
      const payload = JSON.stringify(cp);
      db.prepare("INSERT INTO dream_steps VALUES(?,?,?,?,?)").run(
        cp.id,
        shift,
        context.workflowRunId,
        payload,
        sha256(payload),
      );
      checkpoints.push(cp.id);
    },
  });
  function register(role: (typeof roles)[number], action: () => void) {
    runner.runtime.tools.register({
      name: role,
      description: role,
      inputSchema: { type: "object" },
      mutating: true,
      execute: async () => {
        stage = role;
        if (!cached) action();
        return {
          role,
          completed: new Date().toISOString(),
          observations: evidence.length,
          cached: !!cached,
        };
      },
    });
  }
  register("Archivist", () => {
    history = archiveCase();
  });
  register("Dreamer", () => {
    v = dream(history);
    const row = atomic(db, () => {
      db.prepare(
        "INSERT OR IGNORE INTO dreams(fingerprint,shift,started) VALUES(?,?,?)",
      ).run(v.fingerprint, shift, started);
      return db
        .prepare("SELECT * FROM dreams WHERE fingerprint=?")
        .get(v.fingerprint)!;
    });
    shift = String(row.shift);
    if (row.receipt !== null) {
      if (typeof row.receipt !== "string" || sha256(row.receipt) !== row.hash)
        throw new Error("Corrupt trial receipt");
      cached = JSON.parse(row.receipt) as TrialReceipt;
      if (
        cached.discoveryId !== v.fingerprint ||
        cached.shift !== shift ||
        cached.workflow.version !== trialVersion
      )
        throw new Error("Incompatible trial");
    }
  });
  register("Experimenter", () => {
    check = execute(db, shift, v, deadline);
    for (const source of ["parent", "fix", "snapshot"] as const) {
      evidence.push(
        check(source, "malformed", 1),
        check(source, "malformed", 2),
        check(source, "regression", 1),
      );
    }
  });
  register("Healer", () => {
    if (
      evidence
        .filter((t) => t.stage === "parent")
        .every((t) => t.verdict === "FAIL") &&
      evidence
        .filter((t) => t.stage === "fix")
        .every((t) => t.verdict === "PASS")
    )
      proposal = historicalProposal(evidence);
  });
  register("Guardian", () => {
    if (!proposal) return;
    const base = blob(history.origin.parent, "markdownlint.js");
    const approved = guardEdit(
      base,
      history.origin.affected.find((f) => f.path === "markdownlint.js")!.before,
      proposal,
    );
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
      evidence.push(check("candidate", name, n, approved.source));
    }
  });
  register("Narrator", () => {
    if (evidence.some((t) => t.seal !== seal(v)))
      throw new Error("Changed regression test");
  });
  const result = await runner.run(graph, { input: {} });
  if (result.status !== "succeeded")
    throw new Error(`${stage}: trial stopped; no verified outcome`);
  if (cached) return { cached: true, receipt: cached };
  if (checkpoints.length !== roles.length + 1 || !v! || !history!)
    throw new Error("Incomplete workflow");
  const record = makeTrialReceipt(history, v, evidence, patch, {
    shift,
    started,
    run: result.id,
    checkpoints,
  });
  const payload = JSON.stringify(record);
  if (
    db
      .prepare(
        "UPDATE dreams SET receipt=?,hash=? WHERE fingerprint=? AND receipt IS NULL",
      )
      .run(payload, sha256(payload), v.fingerprint).changes !== 1
  )
    throw new Error("Duplicate trial completion");
  return { cached: false, receipt: record };
}
