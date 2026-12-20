import { execFileSync } from "node:child_process";
import { totalmem } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createQaDirectory } from "./morning-qa-storage.ts";
import { calibration, study, type Plan } from "./stability-accounting.ts";
import {
  openBrowser,
  SessionFailure,
  type Browser,
} from "./stability-browser.ts";
import { syntheticPage } from "./stability-page.ts";
import { monitor, prepareSession } from "./stability-session.ts";
import { evidence, hash } from "./stability-workflow.ts";

const utc = () => new Date().toISOString();
export function supervised(args: string[], terminal: boolean) {
  if (terminal && args.length === 1 && args[0] === "--supervised-calibration")
    return calibration;
  if (terminal && args.length === 1 && args[0] === "--supervised-six-hours")
    return study;
  throw new Error(
    "Requires an interactive terminal and an explicit supervised mode",
  );
}

export async function runSession(
  root: string,
  plan: Plan,
  revision: string,
  launch = openBrowser,
) {
  const start = performance.now();
  const started = utc();
  const files = evidence(root);
  const abort = new AbortController();
  const cancel = () => abort.abort(new Error("Operator interrupted"));
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  const { trial, html } = syntheticPage();
  const mode = plan === study ? "six-hour observation" : "short calibration";
  let browser: Browser | undefined;
  let summary: Awaited<ReturnType<typeof monitor>> | undefined;
  let clean = false;
  let error: string | undefined;
  let setupMs = 0;
  files.create("errors.jsonl", "");
  for (const signal of signals) process.once(signal, cancel);
  try {
    browser = await launch(html, abort);
    const baseline = await prepareSession(browser);
    const manifest = {
      started,
      mode,
      plan,
      revision,
      node: process.version,
      hostMemory: totalmem(),
      synthetic: true,
      fixtureHash: hash(trial),
      pageHash: hash({ html }),
      identity: browser.identity,
      baseline,
    };
    files.create("manifest.json", JSON.stringify(manifest, null, 2) + "\n");
    setupMs = performance.now() - start;
    summary = await monitor(
      browser,
      baseline.at(-1)!,
      files,
      hash(manifest),
      plan,
      abort.signal,
    );
    error = summary.reason;
  } catch (e) {
    setupMs = performance.now() - start;
    error = e instanceof Error ? e.message : "Setup failed";
  } finally {
    try {
      if (browser) clean = await browser.close();
    } catch {
      error ??= "Browser cleanup failed";
    }
    for (const signal of signals) process.off(signal, cancel);
  }
  if (abort.signal.aborted) error ??= abort.signal.reason.message;
  if (!clean) error ??= "Unclean browser shutdown";
  const failed =
    summary?.verdict === "FAIL" ||
    abort.signal.reason instanceof SessionFailure;
  const verdict = failed
    ? "FAIL"
    : error
      ? "ABORTED"
      : (summary?.verdict ?? "ABORTED");
  if (error) files.append("errors.jsonl", { at: utc(), error });
  const finalizationMs =
    performance.now() - start - setupMs - (summary?.times.elapsedMs ?? 0);
  files.create(
    "summary.json",
    JSON.stringify(
      {
        ...summary,
        started,
        ended: utc(),
        mode,
        verdict,
        error,
        clean,
        setupMs,
        finalizationMs,
      },
      null,
      2,
    ) + "\n",
  );
  const times = summary?.times;
  files.create(
    "summary.md",
    `# Dream Console · ${mode} · ${verdict}

Synthetic session only. Not a Dream Receipt. ${plan === calibration ? "This is not six-hour evidence." : ""}

- Revision: ${revision}
- Omega: ${summary?.runId ?? "not reconciled"}
- Measured: ${summary?.measured ?? 0}/${plan.count}; active observations: ${summary?.active ?? 0}/${plan.active.length}
- Late: ${summary?.late ?? 0}; missed: ${summary?.missed.length ?? 0}; unattempted: ${summary?.unattempted ?? plan.count}
- Setup: ${setupMs.toFixed(2)} ms; finalization: ${finalizationMs.toFixed(2)} ms
- Observation window: ${times?.windowMs ?? 0} ms; active, resource, idle, overhead and gaps (ms): ${times ? JSON.stringify(times.ms) : "not started"}
- After window (ms): ${JSON.stringify(times?.afterWindowMs ?? null)}
- Agent interaction latency (ms): ${JSON.stringify(summary?.latency ?? null)}
- Unavailable readings: ${summary?.unavailable.join(", ") || "None reported"}. First CPU delta has no previous reading.
- Browser closed normally and scratch removed: ${clean}
- Diagnostic: ${error ?? (summary?.verdict === "INCONCLUSIVE" ? "Check gaps and resource or latency trends in summary.json" : "None")}

See observations.jsonl for process, memory, CPU, rendering, state and interaction readings. Null means unavailable. Checkpoint digests cover each observation.
`,
  );
  return verdict;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const plan = supervised(
    process.argv.slice(2),
    !!(process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY),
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
  const root = createQaDirectory("stability");
  console.log(`Synthetic Dream Console session: ${root}`);
  const verdict = await runSession(root, plan, revision);
  console.log(verdict);
  if (verdict !== "PASS") process.exitCode = 1;
}
