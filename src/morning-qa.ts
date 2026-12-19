import {
  AgentWorkflowRunner,
  type AgentWorkflow,
} from "@future-agi/omega-core/workflow";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checks, fixtures, type Check } from "./morning-qa-cases.ts";
import { createQaDirectory } from "./morning-qa-storage.ts";
import { directory } from "./paths.ts";

const now = () => new Date().toISOString();
const digest = (value: object) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

function evaluate(check: Check) {
  const started = now();
  const start = performance.now();
  let observed: string;
  let status: "PASS" | "FAIL" | "INCONCLUSIVE";
  try {
    observed = check.observe();
    status = observed === check.expected ? "PASS" : "FAIL";
  } catch (error) {
    status = "INCONCLUSIVE";
    observed =
      error instanceof Error ? error.message : "No observation available";
  }
  return {
    id: check.id,
    expected: check.expected,
    observed,
    status,
    started,
    ended: now(),
    elapsedMs: performance.now() - start,
  };
}

type Result = ReturnType<typeof evaluate> & {
  workflowRunId: string;
  checkpoint: string;
};

// One invocation, one new directory. No resume, cached results or shared ledger.
export async function runChecks(
  root: string,
  cases: readonly Check[],
  fixture: object,
  revision: string,
) {
  const ids = cases.map((c) => c.id);
  if (!ids.length || new Set(ids).size !== ids.length)
    throw new Error("Missing or duplicate QA cases");
  const output = directory(root, true);
  const graph: AgentWorkflow = {
    id: "rem-morning-qa",
    name: "Morning Report functional QA",
    version: "1",
    nodes: ids.map((id) => ({ id, kind: "tool", config: { tool: id } })),
    edges: ids
      .slice(1)
      .map((target, i) => ({ id: `to-${target}`, source: ids[i]!, target })),
  };
  const input = {
    session: randomUUID(),
    revision,
    fixtureHash: digest(fixture),
    started: now(),
  };
  const create = (name: string, text: string) =>
    writeFileSync(join(output, name), text, {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
  const append = (name: string, row: object) =>
    appendFileSync(join(output, name), JSON.stringify(row) + "\n", {
      flush: true,
    });
  create(
    "manifest.json",
    JSON.stringify(
      { ...input, graph, node: process.version, synthetic: true },
      null,
      2,
    ) + "\n",
  );
  create("results.jsonl", "");
  create("checkpoints.jsonl", "");
  const results: Result[] = [];
  const checkpoints: string[] = [];
  let pending: ReturnType<typeof evaluate> | undefined;
  let finished = false;
  const runner = new AgentWorkflowRunner({
    journal: false,
    durability: "sync",
    maxConcurrency: 1,
    onCheckpoint(cp, { workflowRunId }) {
      append("checkpoints.jsonl", { workflowRunId, checkpoint: cp });
      checkpoints.push(cp.id);
      if (cp.phase === "finished") {
        finished = true;
        return;
      }
      // Never count an observation until Omega acknowledges its own step.
      const node =
        pending &&
        (cp.state.nodes as Record<string, { content: { digest: string } }>)[
          pending.id
        ];
      if (
        cp.phase !== "after_superstep" ||
        !pending ||
        cp.superstep !== results.length ||
        cp.completedNodeIds.at(-1) !== pending.id ||
        node?.content.digest !== digest(pending)
      )
        throw new Error("Unreconciled QA checkpoint");
      const row = { ...pending, workflowRunId, checkpoint: cp.id };
      append("results.jsonl", row);
      results.push(row);
      pending = undefined;
    },
  });
  for (const check of cases) {
    runner.runtime.tools.register({
      name: check.id,
      description: check.id,
      inputSchema: { type: "object" },
      execute: async () => {
        if (pending || ids[results.length] !== check.id)
          throw new Error("Unexpected QA step");
        pending = evaluate(check);
        return { digest: digest(pending) };
      },
    });
  }
  const run = await runner.run(graph, { input, sessionId: input.session });
  if (
    run.status !== "succeeded" ||
    !finished ||
    checkpoints.length !== cases.length + 1 ||
    results.length !== cases.length ||
    results.some((r) => r.workflowRunId !== run.id)
  )
    throw new Error("Incomplete Morning Report QA workflow");

  const count = (status: Result["status"]) =>
    results.filter((r) => r.status === status).length;
  const casesText = results
    .map(
      (r) => `### ${r.id} — ${r.status}

- Expected: ${r.expected}
- Observed: ${r.observed}
- UTC: ${r.started} → ${r.ended} (${r.elapsedMs.toFixed(3)} ms)
- Checkpoint: ${r.checkpoint}`,
    )
    .join("\n\n");
  create(
    "summary.md",
    `# REM Morning Report · Functional QA

Synthetic fixtures only. Not a Dream Receipt or a historical experiment.

Omega run: ${run.id} · revision: ${revision}

${run.startedAt} → ${run.endedAt} · ${checkpoints.length} checkpoints (including finish)

${count("PASS")} passed · ${count("FAIL")} failed · ${count("INCONCLUSIVE")} inconclusive

${casesText}
`,
  );
  return results.every((r) => r.status === "PASS");
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  if (
    process.argv.length !== 3 ||
    process.argv[2] !== "--supervised-calibration" ||
    !process.stdin.isTTY ||
    !process.stdout.isTTY
  )
    throw new Error(
      "Requires --supervised-calibration in an interactive terminal",
    );
  const revision = execFileSync(
    "/usr/bin/git",
    ["rev-parse", "--verify", "HEAD"],
    {
      cwd: import.meta.dirname,
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin" },
    },
  ).trim();
  const root = createQaDirectory("run");
  console.log(`Synthetic QA output: ${root}`);
  const passed = await runChecks(root, checks, fixtures, revision);
  console.log(join(root, "summary.md"));
  if (!passed) process.exitCode = 1;
}
