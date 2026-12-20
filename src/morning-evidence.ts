import type { AgentWorkflowCheckpoint } from "@future-agi/omega-core/workflow";
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { archiveCase, blob, sha256 } from "./archivist.ts";
import { directory, readRegular } from "./paths.ts";
import { limits } from "./limits.ts";
import { boundary, proofInputs, verifyRestoration } from "./proof-evidence.ts";
import { compareProofNames } from "./proof-state.ts";
import { receipt, version, type DreamReceipt } from "./receipt.ts";
import { cachedTrial } from "./trial.ts";
import {
  contract,
  roles,
  validateStep,
  verifiedJson,
} from "./trial-recovery.ts";
import type { TrialReceipt } from "./trial-receipt.ts";

export type Stage = {
  role: string;
  started: string;
  ended: string;
  checkpoint: string;
};
export type Finding = {
  kind: "Trial" | "Replay" | "Recovery proof";
  title: string;
  decision: string;
  reason: string;
  id: string;
  file: string | null;
  hash: string;
  parent: string;
  fix: string;
  snapshot?: string;
  stages: Stage[];
  checkpoints: number;
  recoveries: string[];
  started: string | null;
  ended: string;
  checks: {
    name: string;
    exit: number;
    verdict: string;
    attempt: number;
    ms: number;
  }[];
  candidate: string;
  flags: string[];
};
export type Morning = { findings: Finding[]; warnings: string[] };

function requireEvidence(ok: unknown): asserts ok {
  if (!ok) throw new Error("Unverified report evidence");
}
function time(value: unknown) {
  requireEvidence(
    typeof value === "string" && new Date(value).toISOString() === value,
  );
  return Date.parse(value);
}
export function privateDir(path: string) {
  const root = directory(path);
  const stat = lstatSync(root);
  requireEvidence(stat.uid === process.getuid?.() && !(stat.mode & 0o077));
  return root;
}
function read(path: string) {
  return readRegular(
    path,
    (s) =>
      s.uid === process.getuid?.() && !(s.mode & 0o077) && s.size <= 2_000_000,
  ).toString("utf8");
}

// A normal read-only WAL connection can create or alter shared-memory files.
// Never ignore committed WAL pages, recover a journal or initialize a ledger.
function stamp(path: string) {
  const stat = lstatSync(path);
  requireEvidence(
    stat.isFile() &&
      stat.nlink === 1 &&
      stat.uid === process.getuid?.() &&
      !(stat.mode & 0o022),
  );
  for (const ext of ["-wal", "-journal"]) {
    const side = lstatSync(path + ext, { throwIfNoEntry: false });
    requireEvidence(!side || (side.isFile() && !side.size));
  }
  return [stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(":");
}
function inspect(root: string, collect: (db: DatabaseSync) => Morning) {
  const path = join(privateDir(root), "controller.sqlite");
  const before = stamp(path);
  const db = new DatabaseSync(
    pathToFileURL(path).href + "?mode=ro&immutable=1",
    {
      readOnly: true,
      allowExtension: false,
      enableDoubleQuotedStringLiterals: false,
    },
  );
  try {
    db.exec(
      "PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA temp_store=MEMORY",
    );
    requireEvidence(
      db.prepare("PRAGMA integrity_check").get()?.integrity_check === "ok" &&
        !db.prepare("PRAGMA foreign_key_check").get(),
    );
    requireEvidence(
      db
        .prepare(
          "SELECT 1 FROM policy WHERE id=1 AND simulated=0 AND micros=0 AND caps=?",
        )
        .get(JSON.stringify(limits)),
    );
    const result = collect(db);
    requireEvidence(before === stamp(path));
    return result;
  } finally {
    db.close();
  }
}

type Row = Record<string, unknown>;
class HarnessMismatch extends Error {}
function verifiedReplay(db: DatabaseSync, row: Row) {
  const saved = verifiedJson<DreamReceipt>(row.receipt, row.hash, "replay");
  const history = archiveCase();
  const {
    shift,
    workflow,
    reproduction: { trials },
  } = saved;
  const expected = receipt(
    history,
    trials,
    shift,
    workflow.run,
    workflow.checkpoints,
  );
  if (
    saved.testIntegrity.harness !== expected.testIntegrity.harness ||
    saved.environment.harnessHash !== expected.environment.harnessHash
  )
    throw new HarnessMismatch();
  requireEvidence(
    row.version === version &&
      shift === row.shift &&
      row.fingerprint === history.discoveryId &&
      JSON.stringify({ ...expected, created: saved.created }) === row.receipt,
  );
  requireEvidence(
    trials.length === 4 &&
      trials.every((t, i) => {
        const source = i < 2 ? "parent" : "fix";
        return (
          t.revision === history.origin[source] &&
          t.task === `${source}-${1 + (i % 2)}`
        );
      }),
  );
  const rows = db
    .prepare(
      "SELECT task,payload,hash FROM trials WHERE shift=? ORDER BY rowid",
    )
    .all(shift);
  requireEvidence(
    rows.length === trials.length &&
      rows.every(
        (r, i) =>
          r.task === trials[i]?.task &&
          r.payload === JSON.stringify(trials[i]) &&
          r.hash === sha256(String(r.payload)),
      ),
  );
  return saved;
}

function timeline(db: DatabaseSync, r: TrialReceipt | DreamReceipt) {
  const trial = "started" in r;
  const order = trial ? roles : ["Archivist", "Experimenter"];
  const table = trial ? "dream_steps" : "replay_checkpoints";
  const stages: Stage[] = [];
  const recoveries: string[] = [];
  const ids = r.workflow.checkpoints;
  requireEvidence(
    ids.length === order.length + 1 && new Set(ids).size === ids.length,
  );
  let last = trial ? time(r.started) : 0;
  let previousRun: unknown;
  let graph: unknown;
  let trialInput: object | undefined;
  for (const [i, id] of ids.entries()) {
    requireEvidence(typeof id === "string" && /^[\w-]{1,128}$/.test(id));
    const row = db
      .prepare(`SELECT * FROM ${table} WHERE id=? AND shift=?`)
      .get(id, r.shift);
    requireEvidence(row && typeof row.run === "string" && row.run);
    const cp = verifiedJson<AgentWorkflowCheckpoint>(
      row.payload,
      row.hash,
      "checkpoint",
    );
    graph ??= cp.graphFingerprint;
    requireEvidence(
      cp.id === id &&
        graph &&
        graph === cp.graphFingerprint &&
        cp.phase === (i === order.length ? "finished" : "after_superstep") &&
        JSON.stringify(cp.completedNodeIds) ===
          JSON.stringify(order.slice(0, i + 1)),
    );
    if (trial) {
      // Receipts issued before resumable trials have a literal empty input.
      trialInput ??=
        JSON.stringify(cp.state.input) === "{}"
          ? {}
          : {
              shift: r.shift,
              started: r.started,
              contract,
              version: r.workflow.version,
            };
      validateStep(cp, i, trialInput);
    }
    requireEvidence(Array.isArray(cp.state.steps));
    for (const [index, recorded] of stages.entries()) {
      const earlier = cp.state.steps[index];
      requireEvidence(
        earlier &&
          typeof earlier === "object" &&
          !Array.isArray(earlier) &&
          earlier.nodeId === recorded.role &&
          earlier.startedAt === recorded.started &&
          earlier.endedAt === recorded.ended,
      );
    }
    if (i < order.length) {
      const step = cp.state.steps[i];
      requireEvidence(
        step &&
          typeof step === "object" &&
          !Array.isArray(step) &&
          typeof step.startedAt === "string" &&
          typeof step.endedAt === "string" &&
          typeof step.nodeId === "string" &&
          step.nodeId === order[i] &&
          step.status === "succeeded" &&
          time(step.startedAt) >= last &&
          time(step.endedAt) >= time(step.startedAt) &&
          time(step.endedAt) <= time(cp.createdAt),
      );
      stages.push({
        role: step.nodeId,
        started: step.startedAt,
        ended: step.endedAt,
        checkpoint: id,
      });
    }
    requireEvidence(time(cp.createdAt) >= last);
    last = time(cp.createdAt);
    if (previousRun && previousRun !== row.run)
      recoveries.push(
        `Omega run transition at ${order[i] ?? "final"} checkpoint · ${cp.createdAt}`,
      );
    previousRun = row.run;
  }
  requireEvidence(
    previousRun === r.workflow.run && last <= time(trial ? r.ended : r.created),
  );
  return { stages, recoveries };
}

function checks(db: DatabaseSync, r: DreamReceipt | TrialReceipt) {
  const records =
    "started" in r ? r.reproduction.evidence : r.reproduction.trials;
  if ("started" in r) {
    const stages = ["parent", "fix", "snapshot"];
    if (r.repair.patch) stages.push("candidate");
    const order = stages.flatMap((stage) => [
      `${stage}-malformed`,
      `${stage}-malformed`,
      `${stage}-regression`,
    ]);
    if (r.repair.patch)
      order.push("candidate-missing", "candidate-lint", "candidate-clean");
    requireEvidence(
      order.length === records.length &&
        r.reproduction.evidence.every(
          (item, i) => order[i] === `${item.stage}-${item.check}`,
        ),
    );
  }
  const attempts = db
    .prepare(
      "SELECT * FROM attempts WHERE shift=? AND status='passed' AND kind='experiment' ORDER BY id",
    )
    .all(r.shift);
  requireEvidence(records.length === attempts.length && records.length > 0);
  let last = "started" in r ? time(r.started) : 0;
  const sourceHashes = new Map<string, string>();
  const repeats = new Map<string, number>();
  return records.map((item, i) => {
    const a = attempts[i]!;
    const name = "stage" in item ? `${item.stage}-${item.check}` : item.task;
    let task = name;
    if ("stage" in item) {
      requireEvidence("started" in r);
      const repeat = (repeats.get(name) ?? 0) + 1;
      repeats.set(name, repeat);
      task = `${name}-${repeat}`;
      if (item.stage === "candidate")
        requireEvidence(item.sourceHash === r.repair.patch?.afterHash);
      else {
        if (!sourceHashes.has(item.revision))
          sourceHashes.set(
            item.revision,
            sha256(blob(item.revision, "markdownlint.js")),
          );
        requireEvidence(sourceHashes.get(item.revision) === item.sourceHash);
      }
    }
    const started = time(item.started),
      ended = time(item.ended);
    requireEvidence(
      a.id === item.attempt &&
        a.defect === r.discoveryId &&
        a.requests === 0 &&
        a.reserved === 0 &&
        a.used === 0 &&
        a.task === task &&
        Number(a.deadline) - Number(a.started) <= limits.experimentMs &&
        started >= last &&
        started >= Number(a.started) &&
        ended >= started &&
        ended <= Number(a.deadline) &&
        ended <= time("started" in r ? r.ended : r.created) &&
        Number.isInteger(item.exit) &&
        item.exit >= 0 &&
        item.exit <= 255 &&
        ["PASS", "FAIL", "INCONCLUSIVE"].includes(item.verdict),
    );
    last = ended;
    return {
      name,
      exit: item.exit,
      verdict: item.verdict,
      attempt: item.attempt,
      ms: ended - started,
    };
  });
}

function verifyRecovery(
  db: DatabaseSync,
  root: string,
  r: TrialReceipt,
  hash: unknown,
  events: string[],
) {
  const { report, workers } = JSON.parse(read(join(root, "verified.json")));
  const { before, workers: prefix } = JSON.parse(
    read(join(root, "interrupted.json")),
  );
  const after = verifyRestoration(
    db,
    proofInputs(),
    before,
    join(root, ".rem"),
  );
  const count = after.evidence.length;
  requireEvidence(
    report.shift === r.shift &&
      report.started === r.started &&
      report.receiptHash === hash &&
      report.decision === r.decision &&
      report.receipt === join(root, ".rem", `dream-${r.discoveryId}.json`) &&
      report.checkpoints === after.steps.length &&
      report.inference === r.repair.inference &&
      report.publication === r.publication &&
      report.targetGate === r.quality.gate &&
      report.runs[0] === before.run &&
      report.runs[1] === after.run &&
      events.length === 1 &&
      report.interruptedAfter === boundary &&
      report.additional === count - boundary &&
      report.outstanding === 0 &&
      report.experiments === count &&
      Array.isArray(workers) &&
      workers.length === count &&
      new Set(workers).size === count &&
      workers.every(
        (id) => typeof id === "string" && /^[a-f0-9]{64}$/.test(id),
      ) &&
      JSON.stringify(prefix) === JSON.stringify(workers.slice(0, boundary)),
  );
  events.push(
    `Interrupted after ${report.interruptedAfter} acknowledged experiments. ${report.additional} additional experiments after recovery; ${report.outstanding} outstanding.`,
  );
}

function finding(
  db: DatabaseSync,
  row: Row,
  trial: boolean,
  folder?: string,
): Finding {
  const r = trial ? cachedTrial(db, row).receipt : verifiedReplay(db, row);
  const id = r.discoveryId;
  requireEvidence(/^[a-f0-9]{64}$/.test(id) && typeof row.hash === "string");
  const { stages, recoveries } = timeline(db, r);
  const file = join(folder ?? "", folder ? ".rem" : "", `dream-${id}.json`);
  const path = join(".rem", file);
  const exported = lstatSync(path, { throwIfNoEntry: false });
  if (exported)
    requireEvidence(read(path) === JSON.stringify(r, null, 2) + "\n");
  if (folder) {
    requireEvidence("started" in r && exported);
    verifyRecovery(db, join(".rem", folder), r, row.hash, recoveries);
  }
  const common = {
    id,
    file: exported ? file : null,
    hash: row.hash,
    decision: r.decision,
    reason: r.reason,
    parent: r.origin.parent,
    fix: r.origin.fix,
    stages,
    checkpoints: r.workflow.checkpoints.length,
    recoveries,
    checks: checks(db, r),
  };
  if (!("started" in r))
    return {
      ...common,
      kind: "Replay",
      title: r.scenario.title,
      started: null,
      ended: r.created,
      candidate: "Not run",
      flags: r.environment.flags,
    };
  requireEvidence(
    time(r.ended) - time(r.started) <= 180000 &&
      r.testIntegrity.verified &&
      r.repair.inference === "BLOCKED" &&
      r.repair.tirionSession === "NOT_RUN" &&
      r.publication === "BLOCKED",
  );
  const candidate = r.repair.patch
    ? r.reproduction.evidence.some(
        (t) => t.stage === "candidate" && t.verdict === "FAIL",
      )
      ? "Rejected · historical candidate failed a check"
      : r.decision === "PREVENTIVE_REGRESSION"
        ? "Verified on historical parent only"
        : "Unverified · review required"
    : "Not run";
  return {
    ...common,
    kind: folder ? "Recovery proof" : "Trial",
    title: r.scenario.name,
    started: r.started,
    ended: r.ended,
    snapshot: r.snapshot,
    candidate,
    flags: r.reproduction.flags,
  };
}

function collect(db: DatabaseSync, folder?: string): Morning {
  const findings: Finding[] = [],
    warnings: string[] = [];
  const tables = new Set(
    db
      .prepare("SELECT name FROM sqlite_schema WHERE type='table'")
      .all()
      .map((r) => r.name),
  );
  const unsettled = db
    .prepare(
      "SELECT count(*) AS n FROM attempts WHERE status IN ('running','uncertain') OR used IS NULL",
    )
    .get()!.n;
  if (unsettled)
    warnings.push(
      `${unsettled} running or uncertain reservation(s). Reconcile independently; do not retry.`,
    );
  const active =
    tables.has("trial_progress") &&
    db.prepare("SELECT 1 FROM trial_progress").get();
  if (active)
    warnings.push("Incomplete execution: an active trial checkpoint remains.");
  for (const table of folder ? ["dreams"] : ["discoveries", "dreams"]) {
    if (!tables.has(table) || (table === "dreams" && active)) continue;
    const label = folder
      ? "Recovery proof"
      : table === "dreams"
        ? "Trial"
        : "Replay";
    const rows = db.prepare(`SELECT * FROM ${table} LIMIT 2`).all();
    if (!rows.length) continue;
    if (rows.length > 1) {
      warnings.push(`${label}: ambiguous records excluded.`);
      continue;
    }
    if (!rows[0]!.receipt) {
      warnings.push(`${label}: incomplete execution; no final Dream Receipt.`);
      continue;
    }
    try {
      const record = finding(db, rows[0]!, table === "dreams", folder);
      if (!record.file)
        warnings.push(
          `${label}: JSON export missing; verified ledger record only.`,
        );
      findings.push(record);
    } catch (error) {
      warnings.push(
        error instanceof HarnessMismatch
          ? "Replay excluded: the recorded harness hash differs from this checkout. Review it against the original harness."
          : `${label}: verification failed. Check local history, checkpoints and receipt integrity. Excluded from totals.`,
      );
    }
  }
  return { findings, warnings };
}

export function readMorning(): Morning {
  if (!lstatSync(".rem", { throwIfNoEntry: false }))
    return {
      findings: [],
      warnings: ["No local evidence directory. No records were read."],
    };
  const root = privateDir(".rem");
  const result: Morning = { findings: [], warnings: [] };
  const proofs = readdirSync(root)
    .filter((n) => /^podman-proof-[a-zA-Z0-9]{6}$/.test(n))
    .sort(compareProofNames);
  for (const folder of [undefined, ...proofs]) {
    try {
      const state = folder
        ? join(privateDir(join(root, folder)), ".rem")
        : root;
      const data = inspect(state, (db) => collect(db, folder));
      result.warnings.push(...data.warnings);
      if (folder && !data.findings.length)
        result.warnings.push("Recovery proof incomplete or unverified.");
      for (const f of data.findings) {
        if (result.findings.some((other) => other.hash === f.hash)) continue;
        result.findings.push(f);
      }
    } catch {
      result.warnings.push(
        `${folder ? "Recovery proof" : "Controller"}: evidence unavailable. Check permissions, integrity and pending writes.`,
      );
    }
  }
  return result;
}
