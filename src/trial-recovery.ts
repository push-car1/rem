import type {
  AgentWorkflow,
  AgentWorkflowCheckpoint,
} from "@future-agi/omega-core/workflow";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { sha256, snapshotLock } from "./archivist.ts";
import { cases, regression } from "./dreamer.ts";
import { fence, image } from "./isolation.ts";
import { atomic } from "./state.ts";
import { harnessHash } from "./target.ts";
import { trialVersion } from "./trial-receipt.ts";

export const roles = [
  "Archivist",
  "Dreamer",
  "Experimenter",
  "Healer",
  "Guardian",
  "Narrator",
] as const;
export const graph: AgentWorkflow = {
  id: "rem-trial",
  name: "REM short trial",
  version: trialVersion,
  nodes: roles.map((id) => ({ id, kind: "tool", config: { tool: id } })),
  edges: roles
    .slice(1)
    .map((target, i) => ({ id: `to-${target}`, source: roles[i]!, target })),
};

// Omega fingerprints the graph, not the implementation of the experiment.
export const contract = sha256(
  JSON.stringify([
    graph,
    cases,
    regression(),
    snapshotLock,
    harnessHash,
    image,
    fence("experiment"),
  ]),
);

export function verifiedJson<T>(
  payload: unknown,
  hash: unknown,
  label: string,
): T {
  if (typeof payload !== "string" || sha256(payload) !== hash)
    throw new Error(`Corrupt ${label}`);
  return JSON.parse(payload);
}

export function validateStep(
  cp: AgentWorkflowCheckpoint,
  index: number,
  input: object,
) {
  const finished = index === roles.length;
  const completed = roles.slice(0, index + 1);
  const steps = cp.state?.steps;
  if (
    index > roles.length ||
    cp.phase !== (finished ? "finished" : "after_superstep") ||
    cp.superstep !== completed.length - 1 ||
    !cp.graphFingerprint ||
    JSON.stringify(cp.state.input) !== JSON.stringify(input) ||
    JSON.stringify(cp.completedNodeIds) !== JSON.stringify(completed) ||
    JSON.stringify(cp.scheduledNodeIds) !== JSON.stringify(completed) ||
    JSON.stringify(cp.nextNodeIds) !==
      JSON.stringify(roles.slice(index + 1, index + 2)) ||
    JSON.stringify(cp.matchedEdgeIds) !==
      JSON.stringify(graph.edges.slice(0, index + 1).map((e) => e.id)) ||
    !Array.isArray(steps) ||
    steps.length !== completed.length ||
    steps.some(
      (s, i) =>
        !s ||
        typeof s !== "object" ||
        Array.isArray(s) ||
        s.nodeId !== completed[i] ||
        s.superstep !== i ||
        s.status !== "succeeded",
    )
  )
    throw new Error("Incompatible trial checkpoint");
}

// One pinned case, one active cursor. A checkpoint and its cursor advance in
// the same transaction. A stale controller cannot append a second branch.
export function trialJournal(db: DatabaseSync, now: string) {
  db.exec(`CREATE TABLE IF NOT EXISTS trial_progress(
    id INTEGER PRIMARY KEY CHECK(id=1), shift TEXT NOT NULL, started TEXT NOT NULL,
    head TEXT NOT NULL, effects TEXT NOT NULL
  ) STRICT`);
  const active = db.prepare("SELECT * FROM trial_progress").get();
  const shift = active ? String(active.shift) : randomUUID();
  const started = active ? String(active.started) : now;
  const input = { shift, started, contract, version: trialVersion };
  const checkpoints: AgentWorkflowCheckpoint[] = [];
  let head = "";
  let run = "";
  const link = (id: string, runId: string, hash: string) =>
    sha256(JSON.stringify([head, id, runId, hash]));
  for (const row of db
    .prepare("SELECT * FROM dream_steps WHERE shift=? ORDER BY rowid")
    .all(shift)) {
    const cp = verifiedJson<AgentWorkflowCheckpoint>(
      row.payload,
      row.hash,
      "trial checkpoint",
    );
    validateStep(cp, checkpoints.length, input);
    if (
      cp.id !== row.id ||
      typeof row.run !== "string" ||
      !row.run ||
      (checkpoints.length &&
        cp.graphFingerprint !== checkpoints[0]!.graphFingerprint)
    )
      throw new Error("Incompatible trial checkpoint");
    run = row.run;
    head = link(cp.id, run, String(row.hash));
    checkpoints.push(cp);
  }
  if (active && (!head || head !== active.head))
    throw new Error("Broken trial checkpoint chain");
  // Experimenter and Guardian can each commit several observations before
  // Omega emits the next checkpoint. Bind this partial prefix separately.
  const observations = db
    .prepare("SELECT * FROM observations WHERE shift=? ORDER BY rowid")
    .all(shift);
  let effects = "";
  for (const row of observations) {
    if (typeof row.payload !== "string" || sha256(row.payload) !== row.hash)
      throw new Error("Corrupt observation");
    effects = sha256(effects + row.hash);
  }
  if (active && active.effects !== effects)
    throw new Error("Broken trial observation chain");
  return {
    input,
    checkpoints,
    observations,
    run,
    observe(task: string, payload: string) {
      const hash = sha256(payload);
      const next = sha256(effects + hash);
      atomic(db, () => {
        if (
          db
            .prepare(
              "UPDATE trial_progress SET effects=? WHERE shift=? AND head=? AND effects=?",
            )
            .run(next, shift, head, effects).changes !== 1
        )
          throw new Error("Stale trial observation");
        db.prepare("INSERT INTO observations VALUES(?,?,?,?)").run(
          shift,
          task,
          payload,
          hash,
        );
      });
      effects = next;
    },
    append(cp: AgentWorkflowCheckpoint, runId: string) {
      // A failed node is not a committed boundary. Its reservation still
      // governs whether another invocation may do any work.
      if (cp.phase === "failed") return;
      validateStep(cp, checkpoints.length, input);
      const payload = JSON.stringify(cp);
      const hash = sha256(payload);
      const next = link(cp.id, runId, hash);
      atomic(db, () => {
        if (!head) {
          if (db.prepare("SELECT 1 FROM dreams").get())
            throw new Error("Stale trial start");
          db.prepare("INSERT INTO trial_progress VALUES(1,?,?,?,?)").run(
            shift,
            started,
            next,
            effects,
          );
        } else if (
          db
            .prepare(
              "UPDATE trial_progress SET head=? WHERE shift=? AND head=? AND effects=?",
            )
            .run(next, shift, head, effects).changes !== 1
        )
          throw new Error("Stale trial checkpoint");
        db.prepare("INSERT INTO dream_steps VALUES(?,?,?,?,?)").run(
          cp.id,
          shift,
          runId,
          payload,
          hash,
        );
      });
      head = next;
      checkpoints.push(cp);
    },
    // Called inside the receipt transaction, including after a crash between
    // Omega's finished checkpoint and the receipt write.
    complete() {
      if (
        checkpoints.at(-1)?.phase !== "finished" ||
        db
          .prepare("DELETE FROM trial_progress WHERE shift=? AND head=?")
          .run(shift, head).changes !== 1
      )
        throw new Error("Incomplete or stale trial");
    },
  };
}
