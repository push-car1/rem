import {
  AgentWorkflowRunner,
  type AgentWorkflow,
  type AgentWorkflowCheckpoint,
} from "@future-agi/omega-core/workflow";
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { directory } from "./paths.ts";
import { openState } from "./state.ts";
import { Ledger } from "./limits.ts";

const graph: AgentWorkflow = {
  id: "rem-proof",
  name: "REM checkpoint proof",
  version: "1",
  nodes: [
    { id: "receive", kind: "input" },
    { id: "verify", kind: "output" },
  ],
  edges: [{ id: "next", source: "receive", target: "verify" }],
};
const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");
const version = digest(JSON.stringify(graph));
const script = fileURLToPath(import.meta.url);

async function exercise(shift: string, resume: boolean) {
  // The parent selects the private proof directory. No CLI value is a path.
  const db = openState(".");
  const ledger = new Ledger(db);
  db.exec(`CREATE TABLE IF NOT EXISTS snapshots(seq INTEGER PRIMARY KEY, run TEXT, checkpoint TEXT UNIQUE, payload TEXT, hash TEXT);
 CREATE TABLE IF NOT EXISTS effects(key TEXT PRIMARY KEY, artifact TEXT, hash TEXT);
 CREATE TABLE IF NOT EXISTS events(at TEXT,pid INTEGER,run TEXT,event TEXT,detail TEXT);`);
  const log = (run: string, event: string, detail: string) =>
    db
      .prepare("INSERT INTO events VALUES(?,?,?,?,?)")
      .run(new Date().toISOString(), process.pid, run, event, detail);
  const task = "checkpoint-proof";
  const key = `${shift}:${task}:verify`;
  const artifact = JSON.stringify({
    shift,
    task,
    category: "integration-proof",
  });
  const input = {
    input: { shift, task, key, artifactHash: digest(artifact) },
    sessionId: shift,
  };
  const previous = db
    .prepare("SELECT * FROM snapshots ORDER BY seq DESC LIMIT 1")
    .get();
  let restored: AgentWorkflowCheckpoint | undefined;
  let attempt: number | bigint;
  if (resume) {
    if (
      !previous ||
      typeof previous.payload !== "string" ||
      digest(previous.payload) !== previous.hash
    )
      throw new Error("Corrupt checkpoint");
    const saved = JSON.parse(previous.payload);
    const cp: AgentWorkflowCheckpoint = saved.checkpoint;
    if (
      saved.version !== version ||
      saved.run !== previous.run ||
      cp.id !== previous.checkpoint ||
      cp.phase !== "after_superstep" ||
      cp.completedNodeIds.join() !== "receive" ||
      cp.nextNodeIds.join() !== "verify" ||
      JSON.stringify(cp.state.input) !== JSON.stringify(input.input)
    )
      throw new Error("Incompatible checkpoint");
    const pending = db
      .prepare(
        "SELECT id,deadline FROM attempts WHERE shift=? AND task=? AND status='running'",
      )
      .get(shift, task);
    const effect = db.prepare("SELECT * FROM effects WHERE key=?").get(key);
    if (
      !pending ||
      pending.id !== saved.attempt ||
      Number(pending.deadline) <= Date.now() ||
      effect?.artifact !== artifact ||
      effect.hash !== digest(artifact)
    )
      throw new Error("Cannot reconcile");
    attempt = saved.attempt;
    restored = cp;
    log(saved.run, "reconciled", key);
  } else {
    if (previous) throw new Error("Proof already exists");
    attempt = ledger.reserve({ kind: "diagnostic", shift, task }).id;
  }
  const runner = new AgentWorkflowRunner({
    maxConcurrency: 1,
    durability: "sync",
    onCheckpoint(checkpoint, { workflowRunId: run }) {
      const payload = JSON.stringify({
        version,
        shift,
        task,
        run,
        checkpoint,
        attempt,
        policy: 1,
        key,
        artifactHash: digest(artifact),
        parent: previous?.checkpoint ?? null,
      });
      db.prepare(
        "INSERT INTO snapshots(run,checkpoint,payload,hash) VALUES(?,?,?,?)",
      ).run(run, checkpoint.id, payload, digest(payload));
      log(run, checkpoint.phase, checkpoint.id);
    },
    onEvent(event) {
      if (event.kind !== "workflow.step.started") return;
      log(event.workflowRunId, "started", event.nodeId!);
      if (event.nodeId === "verify" && !resume) {
        // Deliberately lose the acknowledgement *after* committing the single effect.
        db.prepare("INSERT INTO effects VALUES(?,?,?)").run(
          key,
          artifact,
          digest(artifact),
        );
        log(event.workflowRunId, "interrupt", key);
        process.kill(process.pid, "SIGKILL");
      }
    },
  });
  const result = restored
    ? await runner.resume(graph, input, {
        checkpoint: restored,
        runId: String(previous!.run),
      })
    : await runner.run(graph, input);
  if (
    !resume ||
    result.status !== "succeeded" ||
    JSON.stringify(result.output) !== JSON.stringify(input.input)
  )
    throw new Error("Workflow did not resume");
  ledger.finish(attempt, "passed");
  log(result.id, "resumed-from", String(previous!.checkpoint));
  db.close();
}

export function launch(
  root: string,
  shift: string,
  mode: "interrupt" | "restore",
) {
  const cwd = directory(root, true);
  return spawnSync(process.execPath, [script, "--proof-worker", mode, shift], {
    cwd,
    env: { PATH: "/usr/bin:/bin", HOME: cwd },
    timeout: 15000,
    encoding: "utf8",
  });
}

export function proof(root: string) {
  const shift = randomUUID();
  const first = launch(root, shift, "interrupt");
  if (first.signal !== "SIGKILL") throw new Error("Interruption failed");
  const second = launch(root, shift, "restore");
  if (second.status !== 0) throw new Error("Restore failed");
  const db = openState(root);
  const events = db.prepare("SELECT * FROM events ORDER BY rowid").all();
  const checkpoints = db
    .prepare("SELECT run,checkpoint,hash FROM snapshots ORDER BY seq")
    .all();
  const effects = db.prepare("SELECT key,hash FROM effects").all();
  db.close();
  if (
    events.filter((e) => e.detail === "receive").length !== 1 ||
    effects.length !== 1 ||
    checkpoints.length !== 3 ||
    new Set(events.map((e) => e.pid)).size !== 2 ||
    new Set(checkpoints.map((c) => c.run)).size !== 2
  )
    throw new Error("Unexpected recovery history");
  return { root, shift, signal: first.signal, events, checkpoints, effects };
}

if (process.argv[1] && resolve(process.argv[1]) === script) {
  const [, , command, mode, shift] = process.argv;
  if (
    process.argv.length === 5 &&
    command === "--proof-worker" &&
    (mode === "interrupt" || mode === "restore") &&
    shift
  )
    await exercise(shift, mode === "restore");
  else if (process.argv.length === 2) {
    openState().close();
    console.log(JSON.stringify(proof(mkdtempSync(".rem/proof-")), null, 2));
  } else throw new Error("Invalid proof mode");
}
