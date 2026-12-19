import { runInNewContext } from "node:vm";
import { behavior } from "./morning-controls.ts";
import { syntheticTrial } from "./morning-fixture.ts";
import { dashboard } from "./morning-html.ts";
import { duration, markdown, seconds, summarize } from "./morning.ts";
import { compareProofNames } from "./proof-state.ts";
import { measureLayout } from "./morning-qa-layout.ts";

export type Check = {
  id: string;
  expected: string;
  observe: () => string;
};

const names = [
  "podman-proof-abcdef",
  "podman-proof-Z00000",
  "podman-proof-900000",
];
const rollover = "2026-12-31T23:59:55.125Z";
const leap = "2024-02-28T23:59:55.125Z";
export const fixtures = {
  trial: syntheticTrial(),
  yearEnd: syntheticTrial(rollover),
  leapDay: syntheticTrial(leap),
  names,
};

function calendar(
  id: string,
  trial: typeof fixtures.trial,
  expected: string,
): Check {
  return {
    id,
    expected,
    observe() {
      const digest = summarize({ findings: [trial], warnings: [] });
      const labels = Array.from(
        dashboard(digest).matchAll(/<time datetime="[^"]+">([^<]+)<\/time>/g),
        (m) => m[1],
      );
      const text = markdown(digest);
      if (!trial.stages.every((s) => text.includes(s.started)))
        return "Markdown timestamp missing";
      return `${labels.length} stages: ${labels[2]} → ${labels[3]}`;
    },
  };
}

// Exercise the real inline event handlers, as in morning-controls.test.ts.
// No browser services or receipt reader are available in this small DOM fixture.
function controls() {
  const rows = fixtures.trial.checks.map((c) => ({
    textContent: c.name,
    dataset: { source: "0", verdict: c.verdict },
    hidden: false,
  }));
  rows.push({
    textContent: "recovery-malformed",
    dataset: { source: "1", verdict: "FAIL" },
    hidden: false,
  });
  let focus = "";
  const agents = fixtures.trial.stages.map(({ role }, i) => ({
    role,
    pressed: "",
    focus: () => {
      focus = role;
    },
    getAttribute: (name: string) =>
      name === "aria-controls" ? `panel-${i}` : null,
    setAttribute(name: string, value: string) {
      if (name === "aria-pressed") this.pressed = value;
    },
    onkeydown: (_event: { key: string; preventDefault: () => void }) => {},
  }));
  const panels = agents.map(() => ({ hidden: false }));
  const query = { value: "", oninput: () => {}, focus() {} };
  const verdict = { value: "", onchange: () => {} };
  const clear = { onclick: () => {} };
  const matches = { textContent: "" };
  const elements: Record<string, object> = {
    theme: {},
    print: {},
    results: {},
    source: { value: "0" },
    query,
    verdict,
    clear,
    matches,
  };
  panels.forEach((panel, i) => {
    elements[`panel-${i}`] = panel;
  });
  runInNewContext(behavior, {
    window: { addEventListener() {} },
    document: {
      getElementById: (id: string) => elements[id],
      querySelectorAll: (s: string) =>
        s === ".agent" ? agents : s === "#results tbody tr" ? rows : [],
    },
  });
  return {
    rows,
    query,
    verdict,
    clear,
    matches,
    agents,
    panels,
    focused: () => focus,
  };
}

export const checks: Check[] = [
  {
    id: "formatting",
    expected: "0.000 s / 0.125 s / 12.000 s / Not recorded",
    observe: () =>
      [
        seconds(0),
        seconds(fixtures.trial.checks[0]!.ms),
        duration(fixtures.trial),
        duration({ ...fixtures.trial, started: null }),
      ].join(" / "),
  },
  calendar(
    "yearEnd",
    fixtures.yearEnd,
    "6 stages: 2026-12-31 23:59:59.125 → 2027-01-01 00:00:01.125",
  ),
  calendar(
    "leapDay",
    fixtures.leapDay,
    "6 stages: 2024-02-28 23:59:59.125 → 2024-02-29 00:00:01.125",
  ),
  {
    id: "proofOrder",
    expected: "podman-proof-900000, podman-proof-Z00000, podman-proof-abcdef",
    observe: () => [...names].sort(compareProofNames).join(", "),
  },
  {
    id: "filtering",
    expected: "parent-malformed / No matching checks / 3 checks shown",
    observe() {
      const { rows, query, verdict, clear, matches } = controls();
      query.value = "  MALFORMED ";
      query.oninput();
      verdict.value = "FAIL";
      verdict.onchange();
      const visible = rows.filter((r) => !r.hidden).map((r) => r.textContent);
      query.value = "absent";
      query.oninput();
      const empty = matches.textContent;
      clear.onclick();
      return [visible.join(","), empty, matches.textContent].join(" / ");
    },
  },
  {
    id: "keyboard",
    expected: "Narrator:5 / Archivist:0",
    observe() {
      const { agents, panels, focused } = controls();
      function press(i: number, key: string) {
        agents[i]!.onkeydown({ key, preventDefault() {} });
        const pressed = agents
          .filter((a) => a.pressed === "true")
          .map((a) => a.role);
        const visible = panels.flatMap((p, j) => (p.hidden ? [] : [j]));
        return pressed.length === 1 && pressed[0] === focused()
          ? `${focused()}:${visible.join()}`
          : "Focus and selection disagree";
      }
      return `${press(0, "ArrowLeft")} / ${press(5, "Home")}`;
    },
  },
  {
    id: "responsive",
    expected: "1280px: 6 columns, fits; 390px: 3 columns, fits",
    observe: () =>
      measureLayout(
        dashboard(summarize({ findings: [fixtures.trial], warnings: [] })),
      ),
  },
];
