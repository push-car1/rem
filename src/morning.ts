import { randomUUID } from "node:crypto";
import { renameSync, writeFileSync } from "node:fs";
import { readMorning, type Finding, type Morning } from "./morning-evidence.ts";
import { directory } from "./paths.ts";
import { roles } from "./trial-recovery.ts";
import type { NightShift } from "./night-shift.ts";
import { nightMarkdown } from "./night-shift-view.ts";

export const title = "REM — While You Were Sleeping";
export const tagline = "Your code dreamed. Here is what it learned.";
// Project history, not findings from the local controller or a live status check.
export const releaseContext = {
  title: "Release context · Outside trial totals",
  notes: [
    [
      "Development case · UTC midnight rollover",
      "In supervised Tirion-assisted functional testing, a synthetic trial exposed a display defect in REM. The timeline appeared to run backwards at midnight. The test failed before the fix and passed after it: stages now show dates across midnight and keep compact times on the same day.",
    ],
    [
      "Live provider connectivity · UNCERTAIN",
      "A separate supervised request reached the provider (HTTP 200). Completion and usage were not verified. The reservation remains in place. Do not retry.",
    ],
  ],
  scope:
    "Autonomous overnight execution is not implemented. These project notes are not Dream Receipts or results from this run.",
} as const;
export const seconds = (ms: number) => `${(ms / 1000).toFixed(3)} s`;
export const duration = (f: Finding) =>
  f.started
    ? seconds(Date.parse(f.ended) - Date.parse(f.started))
    : "Not recorded";
export const agentTime = (s: Finding["stages"][number]) =>
  seconds(Date.parse(s.ended) - Date.parse(s.started));

function recap(f: Finding) {
  const source = f.checks.filter((t) => !t.name.startsWith("candidate-"));
  const candidate = f.checks.length - source.length;
  return [
    `Traced the parent ${f.parent.slice(0, 8)} to upstream fix ${f.fix.slice(0, 8)}.`,
    f.title,
    `${source.length} source checks recorded. ${source.filter((t) => t.verdict === "FAIL").length} failed assertions.`,
    f.candidate === "Not run"
      ? "No patch proposal recorded."
      : "Adapted an upstream fix for the historical parent. No live code changed.",
    `${candidate} candidate checks recorded. ${f.candidate}.`,
    `Checked test integrity. The Dream Receipt links ${f.checkpoints} checkpoints. Publication blocked.`,
  ];
}
function advice(f: Finding) {
  switch (f.decision) {
    case "PREVENTIVE_REGRESSION":
      return "Review the generated regression test for retention. The failure was historical, not a new defect in the pinned snapshot.";
    case "REPRODUCIBLE_SNAPSHOT_FAILURE":
      return "Investigate the failing snapshot and check upstream reports. Current HEAD and novelty are unverified.";
    case "HISTORICAL_REPRODUCED":
      return "The upstream regression was reproduced. This replay did not test current HEAD.";
    case "REPAIR_UNVERIFIED":
      return "Keep the historical patch out of review until its failed or missing checks are reconciled.";
    default:
      return "Inconclusive result. Inspect the recorded checks before drawing conclusions.";
  }
}
export function summarize({ findings, warnings }: Morning) {
  const main = findings.filter((f) => f.kind !== "Recovery proof");
  const trial = main.find((f) => f.kind === "Trial");
  const focus = trial ?? main[0];
  const checks = main.flatMap((f) => f.checks);
  const failures = checks.filter((t) => t.verdict === "FAIL");
  const uncertain = checks.filter((t) => t.verdict === "INCONCLUSIVE");
  const passed = checks.filter((t) => t.verdict === "PASS").length;
  const validated = new Set(
    main.filter((f) => f.decision !== "INCONCLUSIVE").map((f) => f.fix),
  ).size;
  const rejected = main.filter((f) => f.candidate.startsWith("Rejected"));
  const attention = [...warnings];
  if (!focus)
    attention.push(
      "No verified primary receipt. Execution is incomplete or evidence is missing; no result can be inferred.",
    );
  for (const f of main) attention.push(advice(f));
  if (uncertain.length)
    attention.push(`${uncertain.length} inconclusive checks require review.`);
  if (rejected.length)
    attention.push(
      `${rejected.length} rejected candidate(s). Do not apply these patches.`,
    );
  const lead =
    trial?.decision === "PREVENTIVE_REGRESSION"
      ? "In the historical markdownlint CLI, a lint error masked a malformed YAML configuration. The upstream fix and the pinned snapshot passed. This is a regression test to keep, not a new defect."
      : focus?.reason;
  const briefing = focus
    ? `${lead} ${passed} of ${checks.length} recorded assertions passed. ${failures.length} failed${failures.length && failures.every((t) => t.name.startsWith("parent-")) ? " on the historical parent" : ""}. ${uncertain.length} inconclusive.`
    : "No verified primary result is available. Check the evidence gaps below before making decisions.";
  const metrics = [
    [
      "Historical fixes",
      main.length ? String(validated) : "—",
      "Distinct upstream fixes reproduced",
    ],
    [
      "Checks passed",
      checks.length ? `${passed} / ${checks.length}` : "—",
      checks.length
        ? `${failures.length} failed · ${uncertain.length} inconclusive`
        : "No verified checks",
    ],
    [
      "Trial runtime",
      trial ? duration(trial) : "—",
      "Recorded wall time, not uptime",
    ],
    [
      "Checkpoints",
      focus ? String(main.reduce((n, f) => n + f.checkpoints, 0)) : "—",
      "Primary workflow records",
    ],
  ] as const;
  const mode = focus
    ? "Deterministic Omega regression experiments · No AI-assisted work in these receipts. Target quality gate not verified. No live HEAD check."
    : "Execution mode unknown · No verified primary receipt.";
  const resources = focus
    ? `Recorded worker limits: ${focus.flags.filter((s) => /^--(memory|cpus|pids-limit|timeout)=/.test(s)).join(" · ")}. Measured CPU and memory usage not recorded.`
    : "Resource usage not recorded.";
  const summary = trial ? recap(trial) : [];
  const panels = roles.map((role, i) => {
    const step = trial?.stages.find((s) => s.role === role);
    return {
      role,
      step,
      caption: step ? summary[i]! : "No verified trial checkpoint.",
    };
  });
  const events = findings.flatMap((f) => {
    const label =
      f.kind === "Recovery proof" ? "Verified Podman recovery" : f.kind;
    return f.recoveries.map((e) => `${label} · ${e}`);
  });
  const scope =
    "Primary receipts only. Recovery proofs are listed separately, never counted as additional discoveries or runtime.";
  const candidates = trial
    ? `${trial.candidate}. ${rejected.length ? "Review the failed candidate checks below." : "No recorded rejection."}`
    : "No verified candidate evidence.";
  return {
    findings,
    briefing,
    attention,
    metrics,
    mode,
    resources,
    panels,
    events,
    scope,
    candidates,
    trial,
  };
}
export type Digest = ReturnType<typeof summarize>;

function receiptBlock(f: Finding) {
  const ref = f.file
    ? `[Dream Receipt JSON](${f.file})`
    : "JSON export missing";
  return `### ${f.kind} · ${f.decision}

**${f.title}** — ${f.reason}

- ${ref} · SHA-256 \`${f.hash}\`
- Parent \`${f.parent}\` → fix \`${f.fix}\` · snapshot ${f.snapshot ?? "not tested"}
- ${f.started ?? "Start not recorded"} → ${f.ended} · Runtime: ${duration(f)} · ${f.checkpoints} checkpoints
- Candidate: ${f.candidate}

| Attempt | Check | Exit | Assertion | Elapsed |
| ---: | --- | ---: | --- | ---: |
${f.checks.map((c) => `| ${c.attempt} | ${c.name} | ${c.exit} | ${c.verdict} | ${seconds(c.ms)} |`).join("\n")}`;
}
export function markdown(d: Digest, night?: NightShift | null) {
  return `# ${title}

*${tagline}*

## Morning briefing

${d.briefing}

${d.mode}

${d.metrics.map(([name, value, note]) => `- **${name}: ${value}** — ${note}`).join("\n")}

${d.scope} ${d.resources}

## Needs Your Attention

${d.attention.map((a) => `- ${a}`).join("\n")}

## Six-agent trial · UTC

${d.panels.map(({ role, step, caption }) => `- **${role}** · ${step ? `${step.started} → ${step.ended} (${agentTime(step)}) · \`${step.checkpoint}\`` : "Not recorded"} — ${caption}`).join("\n")}

## Candidates & recovery

Candidate review: ${d.candidates}

${d.events.map((e) => `- ${e}`).join("\n") || "No verified recovery events recorded."}

## Discoveries and Dream Receipts

${d.findings.map(receiptBlock).join("\n\n") || "No verified receipts."}

## ${releaseContext.title}

${releaseContext.scope}

${releaseContext.notes.map(([heading, text]) => `### ${heading}\n\n${text}`).join("\n\n")}
${night === undefined ? "" : nightMarkdown(night)}`;
}

export async function exportMorning() {
  const { dashboard } = await import("./morning-html.ts");
  const { readNightShift } = await import("./night-shift.ts");
  const night = readNightShift();
  const digest = summarize(readMorning());
  directory(".rem", true);
  for (const [ext, content] of [
    ["html", dashboard(digest, night)],
    ["md", markdown(digest, night)],
  ] as const) {
    const temp = `.rem/${randomUUID()}.tmp`;
    writeFileSync(temp, content, { flag: "wx", mode: 0o600 });
    renameSync(temp, `.rem/morning.${ext}`);
  }
  return ".rem/morning.html · .rem/morning.md";
}
