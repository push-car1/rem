import { horizon, illustration } from "./morning-art.ts";
import { behavior } from "./morning-controls.ts";
import { css } from "./morning-style.ts";
import type { NightShift } from "./night-shift.ts";
import { nightCss, nightHtml } from "./night-shift-view.ts";
import type { Finding } from "./morning-evidence.ts";
import {
  agentTime,
  duration,
  releaseContext,
  seconds,
  tagline,
  title,
  type Digest,
} from "./morning.ts";
import { sha256 } from "./archivist.ts";

const escape = (value: string | number) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const paths = {
  pulse: "M1 12h5l3-8 4 16 4-13 2 5h4",
  moon: "M21 13A9 9 0 1 1 11 3a8 8 0 0 0 10 10Z",
  sun: "M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0Z",
  print: "M6 9V3h12v6M6 17H3V9h18v8h-3m-12-3h12v7H6zM17 11.5h1",
  audio: "M3 10v4m4-8v12m5-15v18m5-15v12m4-8v4",
  history: "M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v5l4 2",
  check: "M6 12l4 4 8-8",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 6v6l4 3",
  layers: "m2 7 10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5",
  alert: "M12 3 2 21h20zM12 10v4m0 3v.5",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6",
  dawn: "M2 18h20M5 21h14M6 15a6 6 0 0 1 12 0M12 2v3M3 6l2 2m14 0 2-2M1 14h2m18 0h2",
};
function icon(name: keyof typeof paths) {
  return `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`;
}

function metrics(d: Digest) {
  const checks = d.findings
    .filter((f) => f.kind !== "Recovery proof")
    .flatMap((f) => f.checks);
  const passed = checks.filter((c) => c.verdict === "PASS").length;
  const glyphs = ["history", "check", "clock", "layers"] as const;
  return d.metrics
    .map(([label, value, caption], i) => {
      const ring =
        i === 1 && checks.length
          ? `<svg class="ring" aria-hidden="true" viewBox="0 0 48 48"><circle cx="24" cy="24" r="20"/><circle pathLength="100" cx="24" cy="24" r="20" stroke-dasharray="${(100 * passed) / checks.length} 100"/></svg>`
          : "";
      return `<article class="metric"><div><h3>${label}</h3><strong>${escape(value)}</strong></div>
    <span class="glyph">${ring}${icon(glyphs[i]!)}</span><small>${escape(caption)}</small></article>`;
    })
    .join("");
}

function workflow(d: Digest) {
  const spansMidnight =
    d.trial?.started &&
    d.trial.started.slice(0, 10) !== d.trial.ended.slice(0, 10);
  const stageTime = (iso: string) =>
    spansMidnight ? iso.slice(0, 23).replace("T", " ") : iso.slice(11, 23);
  return `<section id="workflow" class="card">
  <div class="row"><h2>Agent workflow</h2><small>Stage starts · UTC</small></div>
  <div class="flow" role="group" aria-label="Select a trial agent">
  ${d.panels
    .map(
      (
        { role, step },
        i,
      ) => `<figure class="node"><button class="agent" id="agent-${i}" aria-controls="panel-${i}" aria-pressed="${i === 0}">
    <span class="number">0${i + 1}</span>${illustration(i)}<b>${escape(role)}</b>
    ${step ? `<time datetime="${escape(step.started)}">${escape(stageTime(step.started))}</time>` : "<small>Not recorded</small>"}</button></figure>`,
    )
    .join("")}
  </div>
  ${d.panels
    .map(
      (
        { role, step, caption },
        i,
      ) => `<article id="panel-${i}" class="stage" aria-labelledby="agent-${i}">
    <div><h3>${escape(role)} · ${step ? agentTime(step) : "Not recorded"}</h3><p>${escape(caption)}</p></div>
    ${step ? `<div class="mono"><b>Checkpoint</b> ${escape(step.checkpoint)}<br>${escape(step.started)} → ${escape(step.ended)}</div>` : ""}</article>`,
    )
    .join("")}
  </section>`;
}

type Check = Finding["checks"][number];
function verdictClass(c: Check) {
  return c.verdict === "PASS"
    ? "pass"
    : c.verdict === "FAIL"
      ? "fail"
      : "unknown";
}
function comparison(d: Digest) {
  const source = d.trial ?? d.findings.find((f) => f.kind === "Replay");
  if (!source) return `<p>${escape(d.candidates)}</p>`;
  function side(label: string, revision: string, checks: Check[]) {
    return `<article class="revision"><div class="row"><h3>${label}</h3><code>${escape(revision.slice(0, 8))}</code></div>
    <div class="segments" aria-hidden="true">${checks.map((c) => `<span class="${verdictClass(c)}"></span>`).join("")}</div>
    ${checks.map((c) => `<div class="row"><span>${escape(c.name)}</span><span class="mono">exit ${escape(c.exit)} · <b class="${verdictClass(c)}">${escape(c.verdict)}</b></span></div>`).join("") || "No recorded checks"}</article>`;
  }
  return `<section class="card"><div class="row"><h2>Historical comparison</h2><small>${escape(source.kind)} · ${escape(source.decision)}</small></div>
  <p>${escape(source.title)}</p><div class="duo">
  ${side(
    "Before · Parent",
    source.parent,
    source.checks.filter((c) => c.name.startsWith("parent-")),
  )}
  ${side(
    "After · Upstream fix",
    source.fix,
    source.checks.filter((c) => c.name.startsWith("fix-")),
  )}
  </div><p>${escape(source.reason)}</p><p><b>Candidate review:</b> ${escape(d.candidates)}</p></section>`;
}

const columns =
  "<thead><tr><th>Attempt</th><th>Check</th><th>Exit</th><th>Assertion</th><th>Elapsed</th></tr></thead>";
function rows(f: Finding, source?: number) {
  return f.checks
    .map(
      (
        c,
      ) => `<tr${source === undefined ? "" : ` data-source="${source}" data-verdict="${escape(c.verdict)}"`}>
    <td>${escape(c.attempt)}</td> <td>${escape(c.name)}</td> <td>${escape(c.exit)}</td> <td><b class="badge ${verdictClass(c)}">${escape(c.verdict)}</b></td> <td>${seconds(c.ms)}</td></tr>`,
    )
    .join("");
}
function experiments(d: Digest) {
  const sources = d.findings.filter((f) => f.checks.length);
  if (!sources.length) return "<p>No verified checks to explore.</p>";
  return `<section class="card interactive" id="results"><div class="row"><h2>Experiment results</h2><output id="matches" aria-live="polite"></output></div>
    <div class="filters"><label class="search">${icon("search")}<input id="query" type="search" placeholder="Search checks…" aria-label="Search experiment results"></label>
    <select id="source" aria-label="Receipt to explore">${sources.map((f, i) => `<option value="${i}"${f === d.trial ? " selected" : ""}>${escape(f.kind)} · ${escape(f.hash.slice(0, 8))}</option>`).join("")}</select>
    <select id="verdict" aria-label="Filter by assertion"><option value="">All assertions</option><option>PASS</option><option>FAIL</option><option>INCONCLUSIVE</option></select><button id="clear">Clear</button></div>
    <div class="scroll" tabindex="0" role="region" aria-label="Filtered results"><table>${columns}<tbody>${sources.map((f, i) => rows(f, i)).join("")}</tbody></table></div>
    <small>One receipt at a time. Filtering does not change report totals.</small></section>`;
}

function record(f: Finding) {
  const link =
    f.file &&
    /^(?:podman-proof-[A-Za-z0-9]{6}\/\.rem\/)?dream-[a-f0-9]{64}\.json$/.test(
      f.file,
    )
      ? `<a href="${escape(f.file)}">Open Dream Receipt JSON</a>`
      : "Receipt export missing";
  const warn = !["PREVENTIVE_REGRESSION", "HISTORICAL_REPRODUCED"].includes(
    f.decision,
  );
  return `<details><summary><strong>${escape(f.kind)}</strong> <span class="badge ${warn ? "unknown" : ""}">${escape(f.decision)}</span>
    <span class="subject">${escape(f.title)}</span><small>${escape(f.ended)} · ${f.checks.length} checks · ${f.checkpoints} checkpoints</small></summary>
    <div class="inside"><p>${escape(f.reason)}</p><p>Candidate: ${escape(f.candidate)} · Runtime: ${duration(f)}</p>
    <p class="mono">${escape(f.started ?? "Start not recorded")} → ${escape(f.ended)}</p>
    <p class="mono">Parent ${escape(f.parent)}<br>Upstream fix ${escape(f.fix)}<br>Snapshot ${escape(f.snapshot ?? "not tested")}</p>
    <div class="scroll" tabindex="0" role="region" aria-label="${escape(f.kind)} checks"><table>${columns}<tbody>${rows(f)}</tbody></table></div>
    <details class="trail"><summary>Checkpoint timeline · UTC</summary><ol>${f.stages.map((s) => `<li><b>${escape(s.role)}</b> · ${agentTime(s)}<p class="mono">${escape(s.started)} → ${escape(s.ended)}<br>${escape(s.checkpoint)}</p></li>`).join("")}</ol></details>
    <p>${link}</p><p class="mono">Discovery ${escape(f.id)}<br>Ledger SHA-256 ${escape(f.hash)}</p></div></details>`;
}

export function dashboard(d: Digest, night?: NightShift | null) {
  const hash = Buffer.from(sha256(behavior), "hex").toString("base64");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${hash}'; base-uri 'none'; form-action 'none'; connect-src 'none'">
<title>REM Dream Console · ${title}</title><style>${css}${night ? nightCss : ""}</style><noscript><style>.interactive,.tools{display:none}</style></noscript></head>
<body id="overview"><a class="skip" href="#briefing">Skip to briefing</a>
<header><div class="wrap row"><a class="logo" href="#overview">${icon("pulse")}<b>REM</b> Dream Console</a>
<nav aria-label="Report sections"><a href="#briefing">Briefing</a><a href="#workflow">Workflow</a><a href="#experiments">Experiments</a><a href="#evidence">Evidence</a></nav>
<div class="tools"><button id="theme" aria-label="Sunrise theme" aria-pressed="false">${icon("sun")}${icon("moon")}<span id="theme-name">Sunrise</span></button>
<button id="print" aria-label="Print report">${icon("print")}<span>Print report</span></button></div></div></header>
<main class="wrap"><section class="hero">${horizon}<div class="intro">
<div class="eyebrow">${icon("dawn")} Morning report <span>/</span> ${escape(d.trial?.ended.slice(0, 10) ?? "Trial date unavailable")}</div>
<h1>While You Were <em>Sleeping</em></h1><p>${tagline}</p>
<div class="hero-actions"><a href="#briefing">View briefing <span aria-hidden="true">↓</span></a>${night ? '<a href="#night-shift">Night Shift ↓</a>' : ""}
<div id="audio" hidden><button id="read">${icon("audio")}Read briefing</button><button id="pause" hidden>Pause</button><button id="stop" hidden>Stop</button></div></div>
</div></section>
<div class="metrics">${metrics(d)}</div>
<div class="duo" id="briefing"><section class="card"><h2>${icon("pulse")}Morning briefing</h2><p id="brief">${escape(d.briefing)}</p><small>${escape(d.mode)}</small></section>
<aside class="card attention"><h2>${icon("alert")}Needs Your Attention</h2><ul>${d.attention.map((a) => `<li>${escape(a)}</li>`).join("")}</ul></aside></div>
${workflow(d)}
<div id="experiments">${comparison(d)}${experiments(d)}</div>
<section id="evidence" class="card"><div class="row"><h2>Dream Receipts</h2>${d.findings.length ? '<button id="expand" class="interactive">Expand evidence</button>' : "No verified receipts."}</div>
<p>${escape(d.scope)}</p>
${d.events.length ? `<details class="trail" open><summary>Recovery timeline</summary><ol>${d.events.map((e) => `<li>${escape(e)}</li>`).join("")}</ol></details>` : "<p>No verified recovery events recorded.</p>"}
${d.findings.map(record).join("\n")}</section>
<section class="context"><h2>${escape(releaseContext.title)}</h2><p>${escape(releaseContext.scope)}</p>
<div class="duo">${releaseContext.notes.map(([heading, text]) => `<article class="card"><h3>${escape(heading)}</h3><p>${escape(text)}</p></article>`).join("")}</div></section>
${night === undefined ? "" : nightHtml(night)}</main><footer class="wrap"><p>${night ? "Historical experiments: " : ""}${escape(d.resources)}</p><p>REM · Offline · Read only. Times reflect recorded activity only.</p></footer>
<script>${behavior}</script></body></html>\n`;
}
