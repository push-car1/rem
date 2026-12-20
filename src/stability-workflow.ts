import {
  AgentWorkflowRunner,
  type AgentWorkflow,
  type AgentWorkflowCheckpoint,
} from "@future-agi/omega-core/workflow";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fsyncSync,
  openSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { directory } from "./paths.ts";

export const hash = (value: object) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function evidence(root: string) {
  const output = directory(root, true);
  let bytes = 0;
  function reserve(n: number) {
    bytes += n;
    if (bytes > 100 * 1024 * 1024)
      throw new Error("Evidence size limit exceeded");
  }
  function create(file: string, text: string | Buffer) {
    reserve(Buffer.byteLength(text));
    writeFileSync(join(output, file), text, {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
  }
  function append(file: string, row: object) {
    const text = JSON.stringify(row) + "\n";
    reserve(Buffer.byteLength(text));
    const fd = openSync(
      join(output, file),
      constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW,
    );
    try {
      writeFileSync(fd, text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }
  function read(file: string) {
    return readFileSync(join(output, file), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  }
  function snapshot(index: number, png: Buffer) {
    const file = `sample-${index}.png`;
    create(file, png);
    return { file, sha256: createHash("sha256").update(png).digest("hex") };
  }
  function verify(index: number, sha256: string) {
    const bytes = readFileSync(join(output, `sample-${index}.png`));
    if (createHash("sha256").update(bytes).digest("hex") !== sha256)
      throw new Error("Screenshot mismatch");
  }
  return { create, append, read, snapshot, verify };
}
export type Evidence = ReturnType<typeof evidence>;

type Step = { id: string };
type Snapshot = { runId: string; checkpoint: AgentWorkflowCheckpoint };
function verifyStep(cp: AgentWorkflowCheckpoint, index: number, sample: Step) {
  const nodes = cp.state.nodes as Record<
    string,
    { content: { digest: string } }
  >;
  if (
    cp.phase !== "after_superstep" ||
    cp.superstep !== index ||
    cp.completedNodeIds.at(-1) !== sample.id ||
    nodes[sample.id]?.content.digest !== hash(sample)
  )
    throw new Error("Observation/checkpoint mismatch");
}

export function reconcile(
  files: Pick<Evidence, "read" | "verify">,
  runId: string,
  ids: string[],
) {
  const saved: Snapshot[] = files.read("checkpoints.jsonl");
  const rows = files.read("observations.jsonl");
  if (
    saved.length !== ids.length + 1 ||
    rows.length !== ids.length ||
    saved.at(-1)?.checkpoint.phase !== "finished" ||
    new Set(saved.map((s) => s.checkpoint.id)).size !== saved.length ||
    saved.some((s) => s.runId !== runId)
  )
    throw new Error("Incomplete checkpoint chain");
  for (const [i, { runId: run, checkpointId, ...sample }] of rows.entries()) {
    const cp = saved[i]!.checkpoint;
    if (run !== runId || sample.id !== ids[i] || cp.id !== checkpointId)
      throw new Error("Wrong observation identity");
    verifyStep(cp, i, sample);
    if (sample.screenshot) files.verify(i, sample.screenshot.sha256);
  }
}

// One fixed node per scheduled boundary. A missed slot records the gap, not a
// replayed measurement. The digest covers the complete observation payload.
export async function observeSteps(
  files: Evidence,
  count: number,
  manifestHash: string,
  observe: (index: number) => Promise<object>,
) {
  const ids = Array.from({ length: count }, (_, i) => `sample${i}`);
  const graph: AgentWorkflow = {
    id: "rem-console-stability",
    name: "Synthetic Dream Console session",
    version: "1",
    nodes: ids.map((id) => ({ id, kind: "tool", config: { tool: id } })),
    edges: ids
      .slice(1)
      .map((target, i) => ({ id: `to-${target}`, source: ids[i]!, target })),
  };
  let next = 0;
  let pending: Step | undefined;
  files.create("checkpoints.jsonl", "");
  files.create("observations.jsonl", "");
  const runner = new AgentWorkflowRunner({
    journal: false,
    durability: "sync",
    maxConcurrency: 1,
    onCheckpoint(cp, { workflowRunId: runId }) {
      files.append("checkpoints.jsonl", { runId, checkpoint: cp });
      if (cp.phase === "finished" || cp.phase === "failed") return;
      if (!pending) throw new Error("Missing observation");
      verifyStep(cp, next, pending);
      files.append("observations.jsonl", {
        runId,
        checkpointId: cp.id,
        ...pending,
      });
      pending = undefined;
      next++;
    },
  });
  ids.forEach((id, i) =>
    runner.runtime.tools.register({
      name: id,
      description: "Observe local synthetic session",
      inputSchema: { type: "object" },
      execute: async () => {
        if (i !== next || pending)
          throw new Error("Unexpected observation order");
        pending = { id, ...(await observe(i)) };
        return { digest: hash(pending) };
      },
    }),
  );
  const run = await runner.run(graph, {
    input: { manifestHash },
    sessionId: randomUUID(),
  });
  if (run.status !== "succeeded")
    throw new Error("Omega observations incomplete");
  reconcile(files, run.id, ids);
  return run.id;
}
