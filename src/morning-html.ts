import { horizon, illustration } from "./morning-art.ts";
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

const css = /* CSS */ `
:root{--ink:#151a39;--dim:#595d76;--purple:#584699;--paper:#fffdf8;--rule:#ded9dc;--mono:ui-monospace,'Liberation Mono',monospace}
*{box-sizing:border-box}body{margin:0;background:linear-gradient(#ece9f6,#fff4e2 80%);color:var(--ink);font:16px/1.55 system-ui,sans-serif;overflow-wrap:anywhere}
h1,h2,h3,p,ul,ol,figure{margin:0}h1,h2{font-family:Georgia,'Liberation Serif',serif;letter-spacing:-.045em;line-height:1.04;font-weight:normal}h1{font-size:clamp(48px,5.8vw,82px);max-width:10em}h2{font-size:clamp(30px,3.2vw,43px)}h3{font-size:1.04rem}small,.note{color:var(--dim);font-size:.88rem}
header{position:relative;isolation:isolate;overflow:hidden;color:white;background:#101632}.sky{position:absolute;right:0;bottom:0;width:min(65%,1000px);height:100%;z-index:-1}
.wrap,main,footer{max-width:1200px;padding-inline:clamp(18px,4vw,56px);margin:auto}.wrap{padding-block:32px 80px}nav,.row,.actions,.section-title,.logo{display:flex;align-items:center;gap:15px;flex-wrap:wrap}nav,.row,.section-title{justify-content:space-between}.logo{gap:10px;font:bold 24px var(--mono);letter-spacing:.12em}.logo svg{width:40px;height:31px}nav{padding-bottom:44px}.tag,.kicker,.stamp,.phase,.eyebrow{font:700 12px/1.4 var(--mono);letter-spacing:.11em;text-transform:uppercase}.stamp{color:#ffe0b1;background:#171d3fcf;padding:7px 13px;border:1px solid #ffffff55;border-radius:30px}.eyebrow{color:#fac79b;margin-bottom:14px}.tagline{color:#ffdaab;font-size:clamp(17px,1.6vw,21px);margin-top:19px}
main{position:relative;margin-top:-40px}section{margin-bottom:32px}.sheet,.metric,details,.box{background:var(--paper);border:1px solid var(--rule);border-radius:18px}.sheet{padding:clamp(21px,3vw,36px);box-shadow:0 10px 30px #2226530a}.kicker{color:var(--purple);margin-bottom:10px}.summary{font-size:clamp(18px,1.6vw,22px);line-height:1.45;max-width:66ch;margin:16px 0 12px}.actions{gap:8px}button{appearance:none;cursor:pointer;border:1px solid #c4bdd5;border-radius:28px;padding:10px 16px;background:none;color:var(--ink);font:600 14px system-ui}button:hover,button:focus-visible{background:#e9e4fb}button#read{background:var(--ink);color:white}button[hidden]{display:none}button:focus-visible,summary:focus-visible,a:focus-visible{outline:3px solid #db692b;outline-offset:4px}
.metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin:24px 0 12px}.metric{padding:18px 16px;border-radius:12px;background:linear-gradient(135deg,var(--tone),#fffaf5);border:none}.metric strong{display:block;font:600 clamp(23px,2.4vw,32px)/1.5 var(--mono);letter-spacing:-.06em}.metric small{font-size:13px}.tag{font-size:11px;letter-spacing:.06em}.attention{margin-top:24px;border:1px solid #efc29d;border-left:5px solid #ef8355;background:#fff0de;padding:20px 24px;border-radius:12px}.attention h2{font:700 21px/1.25 system-ui;letter-spacing:-.03em}.attention ul{padding-left:21px;margin-top:8px}.attention li+li{margin-top:5px}
.section-title{margin-bottom:21px}.timeline{list-style:none;display:grid;grid-template-columns:repeat(6,minmax(0,1fr));padding:0;margin:0 0 24px}.timeline li{position:relative;padding:24px 4px 0 0}.timeline li:before{content:'';position:absolute;width:100%;top:7px;left:0;height:3px;background:linear-gradient(90deg,#595698,#cf7961)}.timeline li:last-child:before{display:none}.timeline li:after{content:'';position:absolute;left:0;top:0;width:12px;height:12px;border-radius:50%;border:3px solid var(--ink);background:#ffc17b}.timeline li.missing:after{background:var(--paper)}.timeline b{display:block;font-size:.94rem}.timeline time{font:12px var(--mono);color:var(--dim)}
.strip{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:15px}.panel{border:2px solid var(--ink);border-radius:7px;box-shadow:4px 4px var(--ink);background:var(--paper);overflow:hidden}.art{position:relative;height:126px;background:radial-gradient(#191f421f 1px,transparent 1.3px) 0 0/5px 5px,linear-gradient(150deg,var(--tone),#fff3d1);border-bottom:2px solid var(--ink)}.art svg{width:100%;height:100%}.phase{position:absolute;top:0;left:0;padding:5px 9px;background:var(--ink);color:white}.panel figcaption{padding:14px 17px 17px}.panel p{font-size:.92rem;margin-top:7px}.panel h3{display:flex;gap:6px;flex-wrap:wrap;align-items:baseline;justify-content:space-between}.panel small{font:12px var(--mono)}
.duo{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-block:26px}.box{padding:20px}.box p+p{margin-top:8px}.box p{font-size:.94rem}.outcome{display:inline-block;background:#eae5f6;color:#473a7b;border-radius:4px;padding:4px 7px;font:700 12px var(--mono);max-width:100%}.outcome.warn{background:#ffe1c4;color:#732e1a}details{margin-top:12px;overflow:hidden}summary{cursor:pointer;padding:20px 23px}summary:hover{background:#f7f2fc}summary strong{margin-right:14px}summary p{margin-top:9px;font-size:1.08rem;font-weight:600}.inside{padding:0 23px 24px}.inside p{margin:8px 0}a{color:var(--purple);text-underline-offset:3px}.inside .note{font:13px/1.6 var(--mono)}.scroll{overflow-x:auto}table{width:100%;border-collapse:collapse;text-align:left;font-size:14px;margin-block:14px}th,td{padding:8px;border-bottom:1px solid var(--rule)}th{background:#f0ecf7}.PASS{color:#176249}.FAIL,.INCONCLUSIVE{color:#9d391e}.clock{font:13px var(--mono)}footer{padding-block:10px 40px;color:var(--dim);font-size:14px}
@media(max-width:900px){.metrics,.strip{grid-template-columns:repeat(2,minmax(0,1fr))}.timeline{grid-template-columns:repeat(3,minmax(0,1fr));gap:14px 0}.sky{width:68%}.timeline li:nth-child(3):before{display:none}.tagline{max-width:22ch}}
@media(max-width:650px){.wrap{padding-block:20px 213px}.sky{height:245px;width:100%;bottom:0;mask-image:linear-gradient(transparent,#000 27%)}nav{padding-bottom:28px}.stamp{font-size:10px}.tagline{max-width:none}.duo,.strip{grid-template-columns:minmax(0,1fr)}.sheet{padding:18px}.metrics{gap:8px}.metric{padding:13px 10px}.metric small{font-size:12px}.metric strong{font-size:clamp(17px,5vw,26px)}.tag{font-size:10px}.timeline b{font-size:12px}.timeline time{font-size:10px}.art{height:110px}.attention{padding:15px}.inside,summary{padding-inline:14px}.timeline li{padding-right:0}.actions{gap:6px}.row{gap:10px}button{padding:9px 12px}}
@media print{@page{margin:14mm}body,header,.sheet,.metric,.box,.attention,details,.outcome,.panel,.art{color:#111!important;background:white!important;box-shadow:none}body{font-size:10pt}header .sky,.actions,nav,.eyebrow,#voice-status{display:none}.tagline,.kicker,.note,small{color:#333}.wrap,main,footer,.sheet{padding:0;margin:0;max-width:none}.sheet{border:0}.tagline{margin:6px 0}h1{font-size:32pt;max-width:none}h2{font-size:18pt}.summary{font-size:12pt}.metrics{grid-template-columns:repeat(4,1fr)}.metric{padding:5px;border:1px solid #ccc}.metric strong{font-size:13pt}.strip{grid-template-columns:repeat(3,1fr)}.art{height:60px}section{margin:14px 0}.panel,.box,.attention,tr,summary,h2{break-inside:avoid}summary,h2{break-after:avoid}.scroll{overflow:visible}details:not([open])>*{display:block}details::details-content{content-visibility:visible}table{font-size:9pt}td,th{padding:4px}a{color:#111}.inside .note{font-size:8pt}}
`;

// No data is interpolated into executable code. Never select a cloud voice.
const behavior = `
const all = selector => Array.from(document.querySelectorAll(selector));
const expand = document.querySelector('#expand');
if (expand) expand.onclick = () => {
  const open = all('details').some(d => !d.open);
  all('details').forEach(d => d.open = open);
};
all('details').forEach(d => d.addEventListener('toggle', () => {
  expand.textContent = all('details').every(item => item.open) ? 'Collapse evidence' : 'Expand evidence';
}));
let closed = [];
window.addEventListener('beforeprint', () => {
  closed = all('details:not([open])'); closed.forEach(d => d.open = true);
});
window.addEventListener('afterprint', () => closed.forEach(d => d.open = false));
document.querySelector('#print').onclick = () => window.print();
const synth = window.speechSynthesis;
if (synth && window.SpeechSynthesisUtterance) {
  const button = document.querySelector('#read');
  const local = () => synth.getVoices().find(v => v.localService === true && /^en(-|$)/i.test(v.lang));
  const update = () => {button.hidden = !local()};
  synth.addEventListener('voiceschanged', update); update();
  let speaking = false;
  button.onclick = () => {
    const stop = () => {speaking=false; button.textContent='Read briefing';};
    if (speaking) {synth.cancel();stop();return;}
    const voice=local(); if (!voice) return update();
    const line = new SpeechSynthesisUtterance(document.querySelector('#brief').textContent);
    line.voice=voice; line.lang=voice.lang; line.onend=stop; line.onerror=stop;
    speaking=true; button.textContent='Stop reading'; synth.speak(line);
  };
}`;
const escape = (value: string | number) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
const colors = [
  "#c3bdf6",
  "#cfc5fc",
  "#eabfdf",
  "#ffc2b3",
  "#ffca8b",
  "#ffe085",
];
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
  return `<details><summary><strong>${escape(f.kind)}</strong><span class="outcome${warn ? " warn" : ""}">${escape(f.decision)}</span><p>${escape(f.title)}</p><small>${escape(f.ended)} · ${f.checks.length} checks · ${f.checkpoints} checkpoints</small></summary>
  <div class="inside"><p>${escape(f.reason)}</p><p>Candidate: ${escape(f.candidate)} · Runtime: ${duration(f)}</p><p class="clock">${escape(f.started ?? "Start not recorded")} → ${escape(f.ended)}</p>
  <p class="note">Parent ${escape(f.parent)}<br>Upstream fix ${escape(f.fix)}<br>Snapshot ${escape(f.snapshot ?? "not tested")}</p>
  <div class="scroll"><table><thead><tr><th>Attempt</th><th>Check</th><th>Exit</th><th>Assertion</th><th>Elapsed</th></tr></thead><tbody>${f.checks.map((c) => `<tr><td>${escape(c.attempt)}</td><td>${escape(c.name)}</td><td>${escape(c.exit)}</td><td class="${escape(c.verdict)}"><b>${escape(c.verdict)}</b></td><td class="clock">${seconds(c.ms)}</td></tr>`).join("")}</tbody></table></div>
  <h3>Checkpoint trail · UTC</h3>${f.stages.map((s) => `<p class="note"><b>${escape(s.role)}</b> ${escape(s.started)} → ${escape(s.ended)}<br>${escape(s.checkpoint)}</p>`).join("")}
  <p>${link}</p><p class="note">Discovery ${escape(f.id)}<br>Ledger SHA-256 ${escape(f.hash)}</p></div></details>`;
}
export function dashboard(d: Digest) {
  const hash = Buffer.from(sha256(behavior), "hex").toString("base64");
  const spansMidnight =
    d.trial?.started &&
    d.trial.started.slice(0, 10) !== d.trial.ended.slice(0, 10);
  const stageTime = (iso: string) =>
    spansMidnight ? iso.slice(0, 23).replace("T", " ") : iso.slice(11, 23);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${hash}'; base-uri 'none'; form-action 'none'; connect-src 'none'">
<title>${title}</title><style>${css}</style></head>
<body><header>${horizon}<div class="wrap">
<nav><div class="logo"><svg aria-hidden="true" viewBox="0 0 44 32"><path d="M0 16h8l5-9 6 20 7-24 5 17 5-8 3 4h5" stroke="#ffbd85" fill="none" stroke-width="3" stroke-linejoin="round"/></svg>REM</div><span class="stamp">Offline · Read only</span></nav>
<p class="eyebrow">Morning report / ${escape(d.trial?.ended.slice(0, 10) ?? "Trial date unavailable")}</p><h1 aria-label="${title}">While You Were<br>Sleeping</h1><p class="tagline">${tagline}</p></div></header>
<main><section class="sheet"><div class="row"><h2>Morning briefing</h2><div class="actions"><button id="read" hidden>Read briefing</button><button id="print">Print report</button></div></div>
<p class="summary" id="brief">${escape(d.briefing)}</p><p class="note">${escape(d.mode)}</p>
<div class="metrics">${d.metrics.map(([label, value, caption], i) => `<div class="metric" style="--tone:${["#e3def9", "#ffe1ce", "#ffefbe", "#d3edec"][i]}"><span class="tag">${label}</span><strong>${escape(value)}</strong><small>${escape(caption)}</small></div>`).join("")}</div>
<p class="note">${escape(d.scope)}</p>
<aside class="attention"><h2>Needs Your Attention</h2><ul>${d.attention.map((a) => `<li>${escape(a)}</li>`).join("")}</ul></aside></section>
<section class="sheet"><p class="kicker">01 / The night in six panels</p><div class="section-title"><h2>Agent timeline</h2><span class="note">Trial stages · Start times in UTC</span></div>
<ol class="timeline">${d.panels.map(({ role, step }) => `<li class="${step ? "" : "missing"}"><b>${role}</b>${step ? `<time datetime="${escape(step.started)}">${escape(stageTime(step.started))}</time>` : "<small>Missing</small>"}</li>`).join("")}</ol>
<div class="strip">${d.panels.map(({ role, step, caption }, i) => `<figure class="panel"><div class="art" style="--tone:${colors[i]}"><span class="phase">0${i + 1}</span>${illustration(i)}</div><figcaption><h3>${role}<small>${step ? agentTime(step) : "Not recorded"}</small></h3><p>${escape(caption)}</p></figcaption></figure>`).join("")}</div></section>
<section><p class="kicker">02 / Decision log</p><h2>Discoveries &amp; outcomes</h2>
<div class="duo"><article class="box"><h3>Candidate review &amp; rejections</h3><p>${escape(d.candidates)}</p></article><article class="box"><h3>Recovery events</h3>${d.events.map((e) => `<p>${escape(e)}</p>`).join("") || "<p>No verified recovery events recorded.</p>"}</article></div>
<div class="row"><h3>Dream Receipts</h3>${d.findings.length ? '<button id="expand">Expand evidence</button>' : "No verified receipts."}</div>
${d.findings.map(record).join("\n")}</section>
<section><p class="kicker">03 / Project history</p><h2>${escape(releaseContext.title)}</h2>
<p class="note">${escape(releaseContext.scope)}</p>
<div class="duo">${releaseContext.notes.map(([heading, text]) => `<article class="box"><h3>${escape(heading)}</h3><p>${escape(text)}</p></article>`).join("")}</div></section>
</main><footer><p>${escape(d.resources)}</p><p>REM · Offline report. Times reflect recorded activity only.</p></footer>
<script>${behavior}</script></body></html>\n`;
}
