import type { NightShift } from "./night-shift.ts";

type Point = NightShift["points"][number];
const title = "Night Shift Stability Report";
const scope =
  "Unattended monitoring of one synthetic Dream Console session. This is not continuous regression testing or AI inference. No time or checks are added to Dream Receipts.";
const unavailable =
  "Study evidence unavailable or inconsistent. No stability verdict reported.";
const ms = (n: number) => `${n.toFixed(2)} ms`;
const clock = (n: number) =>
  new Date(Math.round(n)).toISOString().slice(11, 23);
const utc = (start: number) =>
  new Date(start).toISOString().slice(0, 23).replace("T", " ");
const timing = (n: NightShift) =>
  `${utc(n.origin)} → ${utc(n.origin + n.times.windowMs)} UTC`;
const hours = (n: NightShift) => `${n.times.windowMs / 3600000} hours`;
const metricNames = ["active", "idle", "resource", "overhead", "gap"] as const;
const labels = {
  active: "Functional testing",
  idle: "Passive observation",
  resource: "Resource sampling",
  overhead: "Monitor overhead",
  gap: "Unobserved gaps",
};
const runtime = (n: NightShift) =>
  metricNames.map((k) => [
    labels[k],
    clock(n.times.ms[k]),
    ms(n.times.afterWindowMs[k]),
  ]);
const counts = (n: NightShift) => [
  ["Observation window", hours(n)],
  ["Resource observations", `${n.points.length}/${n.planned}`],
  ["Functional assessments", `${n.active}/${n.assessments}`],
  ["Omega checkpoints", String(n.checkpoints)],
];
const coverage = (n: NightShift) =>
  `${n.missed} missed · ${n.late} late · ${n.checkpoints - 1} observation checkpoints + 1 final checkpoint`;
const continuity = (n: NightShift) =>
  `Browser and document identity matched throughout. ${n.rendererChanges.length} renderer-set change${n.rendererChanges.length === 1 ? "" : "s"}. Shutdown: ${n.clean ? "clean" : "not confirmed"}.`;
const detail = (n: NightShift) =>
  `Setup ${ms(n.setupMs)} and finalization ${ms(n.finalizationMs)} are outside the window. The final assessment started at the last boundary.`;
const latency = (n: NightShift) =>
  `${n.latency.count} agent transitions · ${ms(n.latency.median)} median · ${ms(n.latency.max)} maximum · ${n.latency.p95 == null ? "p95 unavailable (too few readings)" : `${ms(n.latency.p95)} p95`}`;

function series(n: NightShift) {
  const pss = n.points.every((p) => p.pssKiB !== null);
  return [
    {
      label: pss ? "Browser memory · PSS" : "Browser memory · RSS",
      unit: "MiB",
      digits: 1,
      read: (p: Point) => (pss ? p.pssKiB : p.rssKiB),
      scale: 1024,
    },
    {
      label: "CPU · one core",
      unit: "%",
      digits: 3,
      read: (p: Point) => p.cpu,
      scale: 1,
    },
    {
      label: "JavaScript heap",
      unit: "KiB",
      digits: 1,
      read: (p: Point) => p.heapBytes,
      scale: 1024,
    },
    {
      label: "DOM nodes",
      unit: "nodes",
      digits: 0,
      read: (p: Point) => p.domNodes,
      scale: 1,
    },
  ].map(({ label, unit, digits, read, scale }) => {
    const values = n.points.map((p) => {
      const raw = read(p);
      return raw === null ? null : raw / scale;
    });
    const present = values.filter((v) => v !== null);
    const format = (v: number) => v.toFixed(digits);
    const low = Math.min(...present),
      high = Math.max(...present);
    const range = present.length
      ? `${format(low)} – ${format(high)} ${unit}`
      : "Unavailable";
    return {
      label,
      unit,
      values,
      low,
      high,
      format,
      range,
      samples: `${present.length}/${values.length}`,
    };
  });
}
type Series = ReturnType<typeof series>[number];

function chart(s: Series) {
  // Keep original positions and break the line at every unavailable value.
  let pen = false;
  const line: string[] = [];
  const marks = s.values
    .map((value, i) => {
      const x = 4 + (392 * i) / (s.values.length - 1);
      if (value === null) {
        pen = false;
        return `<path class="missing" d="M${x} 30v12"/>`;
      }
      const y =
        s.high === s.low ? 36 : 66 - (60 * (value - s.low)) / (s.high - s.low);
      line.push(`${pen ? "L" : "M"}${x},${y}`);
      pen = true;
      return `<circle cx="${x}" cy="${y}" r="2.2"><title>${s.format(value)} ${s.unit}</title></circle>`;
    })
    .join("");
  return `<figure class="revision"><figcaption class="row"><b>${s.label}</b><small>${s.samples} readings</small></figcaption>
    <strong>${s.range}</strong>
    <svg viewBox="0 0 400 72" role="img" aria-label="${s.label}: ${s.range}. ${s.samples} readings. Values in the observation timeline.">
      <path class="grid" d="M4 6H396M4 36H396M4 66H396"/><path class="trace" d="${line.join(" ")}"/>${marks}</svg></figure>`;
}

function table(n: NightShift, channels: Series[]) {
  const header = [
    "UTC",
    "Observation",
    ...channels.map((s) => `${s.label} (${s.unit})`),
    "Delay (ms)",
  ];
  const rows = n.points.map((p, i) => [
    p.utc.slice(11, 23),
    p.functional ? "Resource + UI" : "Resource",
    ...channels.map((s) => {
      const value = s.values[i];
      return value == null ? "—" : s.format(value);
    }),
    p.delayMs.toFixed(2),
  ]);
  return { header, rows };
}
function notes(n: NightShift) {
  const missing = n.points.flatMap((p, i) =>
    p.cpu === null
      ? [
          i
            ? `${p.utc.slice(11, 19)} (no comparable process delta)`
            : "the first sample (no prior reading)",
        ]
      : [],
  );
  return `Resource series span the observation window. Each chart uses its own measured range. Dashes indicate missing data, not zero.${missing.length ? ` CPU unavailable at ${missing.join(" and ")}.` : ""}`;
}

export function nightMarkdown(n: NightShift | null) {
  if (!n) return `\n## ${title}\n\n${unavailable}\n`;
  const { header, rows } = table(n, series(n));
  return `
## ${title} · ${n.verdict}

${scope}

${timing(n)} · revision ${n.revision.slice(0, 7)} · ${n.version}

${counts(n)
  .map(([label, value]) => `- ${label}: ${value}`)
  .join("\n")}
- ${coverage(n)}
- ${continuity(n)}
- ${latency(n)}

| Activity | In window (hh:mm:ss.sss) | After boundary |
| --- | ---: | ---: |
${runtime(n)
  .map((row) => `| ${row.join(" | ")} |`)
  .join("\n")}

${detail(n)}

### Observation timeline

${notes(n)}

| ${header.join(" | ")} |
| ${header.map(() => "---").join(" | ")} |
${rows.map((row) => `| ${row.join(" | ")} |`).join("\n")}
`;
}

export function nightHtml(n: NightShift | null) {
  if (!n)
    return `<section class="card" id="night-shift"><h2>${title}</h2><p>${unavailable}</p></section>`;
  const channels = series(n);
  const { header, rows } = table(n, channels);
  return `<section class="card" id="night-shift" aria-labelledby="night-heading">
  <div class="row"><div class="eyebrow">Session study · ${n.revision.slice(0, 7)}</div><strong class="badge pass">${n.verdict}</strong></div>
  <h2 id="night-heading">${title}</h2><p>${scope}</p><p class="mono">${timing(n)} · ${n.version}</p>
  <div class="metrics">${counts(n)
    .map(
      ([label, value]) =>
        `<div class="metric"><div><h3>${label}</h3><strong>${value}</strong></div></div>`,
    )
    .join("")}</div>
  <div class="duo"><article class="revision"><h3>Time accounting</h3>
    <div class="runtime"><small>Activity</small><small>In window</small><small>After window</small>
    ${runtime(n)
      .map(
        ([label, value, tail]) =>
          `<span>${label}</span><b>${value}</b><span>${tail}</span>`,
      )
      .join("")}</div>
    <small>${detail(n)}</small></article>
    <article class="revision"><h3>Interaction latency</h3><p>${latency(n)}</p><h3>Browser continuity</h3><p>${continuity(n)}</p><p class="mono">${coverage(n)}</p></article></div>
  <h3>Resource stability</h3><div class="duo charts">${channels.map(chart).join("")}</div>
  <p><small>${notes(n)}</small></p>
  <details><summary><strong>Observation timeline</strong> · ${n.points.length} samples <small>Violet markers include a functional assessment. Expand for measured values in UTC.</small>
  <span class="rail" aria-hidden="true">${n.points.map((p) => `<i class="${p.functional ? "assessment" : "sample"}" title="${p.utc.slice(11, 19)} UTC · ${p.functional ? "Resource + UI" : "Resource"}"></i>`).join("")}</span>
  <span class="row"><small>${n.points[0]!.utc.slice(11, 19)}</small><small>${n.points.at(-1)!.utc.slice(11, 19)}</small></span></summary>
  <div class="scroll" role="region" tabindex="0" aria-label="Night Shift resource observations"><table><thead><tr>${header.map((h) => `<th scope="col">${h}</th>`).join("")}</tr></thead><tbody>
  ${rows.map((r) => `<tr>${r.map((v, i) => `<td data-label="${header[i]}">${v}</td>`).join("")}</tr>`).join("")}</tbody></table></div></details></section>`;
}

export const nightCss = `
#night-shift{margin-top:36px;background:linear-gradient(145deg,color-mix(in srgb,var(--violet) 7%,transparent),transparent 35%),var(--surface)}
#night-shift .eyebrow{color:var(--violet)}#night-heading{margin-top:6px;font-size:clamp(24px,3vw,36px)}
#night-shift .metrics,#night-shift>h3,#night-shift .charts{margin:20px 0 12px}#night-shift .metric{display:block}
#night-shift .metric strong{color:var(--accent);font-size:clamp(21px,2.1vw,30px)}
#night-shift p+h3{margin-top:24px}.runtime{display:grid;grid-template-columns:1fr auto auto;gap:9px 14px;font-size:14px;margin:12px 0}
.runtime :not(:nth-child(3n+1)){font:13px var(--mono);text-align:right;align-self:center}.runtime b{color:var(--cyan)}
.charts figure{--trace:var(--cyan)}.charts figure:nth-child(2){--trace:var(--sun)}.charts figure:nth-child(3){--trace:var(--violet)}
.charts strong{display:block;color:var(--trace);font:600 18px var(--mono);margin:8px 0}.charts svg{display:block;width:100%;color:var(--trace);fill:currentColor}
.charts path{fill:none;stroke:currentColor;stroke-width:1.6}.charts .grid{opacity:.17;stroke-dasharray:3 5}.charts .missing{stroke:var(--muted)}
.rail{display:flex;align-items:center;gap:clamp(2px,.4vw,6px);margin-top:14px}.rail i{flex:1;height:9px;background:var(--cyan);border-radius:4px;opacity:.65}
.rail .assessment{opacity:1;height:24px;background:var(--violet);box-shadow:0 0 10px color-mix(in srgb,var(--violet) 35%,transparent)}
#night-shift .scroll{margin:0 14px 14px}#night-shift summary small{display:block}
@media screen and (max-width:650px){.runtime{font-size:12px;gap:8px}.runtime :not(:nth-child(3n+1)){font-size:11px}
#night-shift tr{display:block;padding:8px 0}#night-shift td{display:flex;justify-content:space-between;text-align:right;white-space:normal;gap:10px;padding:4px}
#night-shift td:before{content:attr(data-label);color:var(--muted);font-weight:400;text-align:left}}
@media print{#night-shift{break-before:page}.charts figure{break-inside:avoid}.charts svg{height:70px}.rail{display:none}#night-shift .scroll{margin:0}#night-shift th,#night-shift td{font-size:8pt}}
`;
