import {
  AgentWorkflowRunner,
  type AgentWorkflow,
} from "@future-agi/omega-core/workflow";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { archiveCase, sha256, type HistoricalCase } from "./archivist.ts";
import { experiment, type Trial } from "./experimenter.ts";
import { receipt, version, type DreamReceipt } from "./receipt.ts";
import { atomic } from "./state.ts";

const graph: AgentWorkflow = {
  id: "rem-history",
  version,
  name: "Historical replay",
  nodes: [
    { id: "Archivist", kind: "tool", config: { tool: "archiveCase" } },
    { id: "Experimenter", kind: "tool", config: { tool: "replayCase" } },
  ],
  edges: [{ id: "reproduce", source: "Archivist", target: "Experimenter" }],
};

function claim(db: DatabaseSync, history: HistoricalCase) {
  const key = history.discoveryId;
  return atomic(db, () => {
    db.prepare(
      "INSERT OR IGNORE INTO discoveries(fingerprint,shift,version) VALUES(?,?,?)",
    ).run(key, randomUUID(), version);
    const row = db
      .prepare("SELECT * FROM discoveries WHERE fingerprint=?")
      .get(key)!;
    if (row.version !== version || typeof row.shift !== "string")
      throw new Error("Incompatible discovery");
    let saved: DreamReceipt | undefined;
    if (row.receipt !== null) {
      if (typeof row.receipt !== "string" || sha256(row.receipt) !== row.hash)
        throw new Error("Corrupt receipt");
      saved = JSON.parse(row.receipt);
      if (
        saved?.discoveryId !== key ||
        saved.shift !== row.shift ||
        saved.workflow.version !== version
      )
        throw new Error("Mismatched receipt");
    }
    return { shift: row.shift, saved };
  });
}

export async function replay(
  db: DatabaseSync,
  collect = archiveCase,
  run = experiment,
) {
  db.exec(`CREATE TABLE IF NOT EXISTS discoveries(fingerprint TEXT PRIMARY KEY,shift TEXT UNIQUE NOT NULL,version TEXT NOT NULL,receipt TEXT,hash TEXT) STRICT;
 CREATE TABLE IF NOT EXISTS replay_checkpoints(id TEXT PRIMARY KEY,shift TEXT NOT NULL REFERENCES discoveries(shift),run TEXT NOT NULL,payload TEXT NOT NULL,hash TEXT NOT NULL) STRICT;`);
  let current:
    | {
        history: HistoricalCase;
        shift: string;
        saved: DreamReceipt | undefined;
        trials?: Trial[];
      }
    | undefined;
  const checkpoints: string[] = [];
  let stage = "Archivist";
  const runner = new AgentWorkflowRunner({
    maxConcurrency: 1,
    journal: false,
    durability: "sync",
    onCheckpoint(cp, context) {
      if (!current || current.saved) return;
      const payload = JSON.stringify(cp);
      db.prepare("INSERT INTO replay_checkpoints VALUES(?,?,?,?,?)").run(
        cp.id,
        current.shift,
        context.workflowRunId,
        payload,
        sha256(payload),
      );
      checkpoints.push(cp.id);
    },
  });
  runner.runtime.tools.register({
    name: "archiveCase",
    description: "Identify the reviewed fix and recover its stable shift",
    inputSchema: { type: "object" },
    mutating: true,
    execute: async () => {
      const history = collect();
      current = { history, ...claim(db, history) };
      return { fingerprint: history.discoveryId, shift: current.shift };
    },
  });
  runner.runtime.tools.register({
    name: "replayCase",
    description: "Run the offline upstream assertion twice per revision",
    inputSchema: { type: "object" },
    mutating: true,
    execute: async () => {
      if (!current) throw new Error("Missing origin");
      if (current.saved) return { cached: true };
      stage = "Experimenter";
      current.trials = run(db, current.shift, current.history);
      return { cached: false, trials: current.trials };
    },
  });
  const result = await runner.run(graph, { input: {} });
  if (result.status !== "succeeded" || !current)
    throw new Error(`${stage} infrastructure failure; no discovery verified`);
  if (current.saved) return { cached: true, receipt: current.saved };
  if (!current.trials || checkpoints.length !== result.checkpoints.length)
    throw new Error("Incomplete replay");
  const record = receipt(
    current.history,
    current.trials,
    current.shift,
    result.id,
    checkpoints,
  );
  const text = JSON.stringify(record);
  const update = db
    .prepare(
      "UPDATE discoveries SET receipt=?,hash=? WHERE fingerprint=? AND receipt IS NULL",
    )
    .run(text, sha256(text), record.discoveryId);
  if (update.changes !== 1) throw new Error("Discovery already finalized");
  return { cached: false, receipt: record };
}
