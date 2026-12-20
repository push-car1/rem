import { dashboard } from "./morning-html.ts";
import { syntheticTrial } from "./morning-fixture.ts";
import { summarize } from "./morning.ts";

// This observer runs in the parent document. The report and its CSP are unchanged.
// Commands are fixed DOM attributes, never source text or unrestricted selectors.
function instrument() {
  const frame = document.querySelector("iframe")!;
  const send = (value: object) =>
    (window as unknown as { reportSample(data: string): void }).reportSample(
      JSON.stringify(value),
    );
  const id = crypto.randomUUID();
  let loaded = false;
  frame.onload = () => {
    if (loaded) return send({ error: "Report reloaded" });
    loaded = true;
    const doc = frame.contentDocument!;
    const byId = (key: string) => doc.getElementById(key)!;
    const input = (key: string) => byId(key) as HTMLInputElement;
    const all = (selector: string) =>
      Array.from(doc.querySelectorAll<HTMLElement>(selector));
    const paint = () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    function state() {
      const agents = all(".agent");
      return {
        selected: all('.agent[aria-pressed="true"]').map((el) => el.id),
        panels: all(".stage:not([hidden])").map((el) => el.id),
        query: input("query").value,
        verdict: input("verdict").value,
        source: input("source").value,
        rows: all("#results tbody tr:not([hidden])").map(
          (el) => el.children[1]!.textContent,
        ),
        theme: doc.documentElement.classList.contains("sunrise"),
        open: all("#evidence details").map((el) => el.hasAttribute("open")),
        metrics: all(".metric strong").map((el) => el.textContent),
        width: frame.contentWindow!.innerWidth,
        columns: new Set(agents.map((el) => el.getBoundingClientRect().left))
          .size,
        fits:
          doc.documentElement.scrollWidth <= doc.documentElement.clientWidth &&
          agents.length === 6 &&
          agents.every(
            (el) => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth,
          ),
        nodes: doc.getElementsByTagName("*").length,
      };
    }
    const change = (key: string, value: string, event: string) => {
      input(key).value = value;
      input(key).dispatchEvent(new Event(event, { bubbles: true }));
    };
    const actions = {
      theme: () => byId("theme").click(),
      agent: () => byId("agent-4").click(),
      search: () => change("query", "malformed", "input"),
      filter: () => change("verdict", "FAIL", "change"),
      expand: () => byId("expand").click(),
      next: () =>
        byId("agent-4").dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowRight" }),
        ),
      restore: () => byId("agent-4").click(),
      mobile: () => {
        frame.width = "390";
        frame.height = "844";
      },
      desktop: () => {
        frame.width = "1440";
        frame.height = "900";
      },
    };
    new MutationObserver(async () => {
      const command = document.documentElement.dataset.step!;
      try {
        const start = performance.now();
        if (Object.hasOwn(actions, command)) {
          actions[command as keyof typeof actions]();
          await paint();
        }
        const view = state();
        send({ id, command, view, latencyMs: performance.now() - start });
      } catch {
        send({ error: "Report interaction failed" });
      }
    }).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-step"],
    });
    send({ id, command: "ready", view: state(), latencyMs: null });
  };
}

export function syntheticPage() {
  const trial = syntheticTrial();
  const digest = summarize({ findings: [trial], warnings: [] });
  const html = dashboard(digest)
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;");
  return {
    trial,
    html: `<!doctype html><meta charset="utf-8"><title>REM synthetic stability fixture</title>
<style>body{margin:0}iframe{border:none}</style>
<iframe width="1440" height="900" srcdoc="${html}"></iframe><script>(${instrument})();</script>`,
  };
}

export type View = {
  selected: string[];
  panels: string[];
  rows: string[];
  metrics: string[];
  query: string;
  verdict: string;
  source: string;
  theme: boolean;
  open: boolean[];
  width: number;
  columns: number;
  fits: boolean;
  nodes: number;
};
export type Reading = {
  id: string;
  command: string;
  view: View;
  latencyMs: number | null;
};
export const prepare = [
  "theme",
  "agent",
  "search",
  "filter",
  "expand",
] as const;
export const exercise = ["next", "restore", "mobile", "desktop"] as const;
export type Command =
  (typeof prepare)[number] | (typeof exercise)[number] | "inspect";

// The expected values are independent of the observed DOM. Verify intermediate
// transitions too: two non-working toggles must not look like a successful round trip.
export function matchesView(view: View, command: string) {
  const phase = ["ready", ...prepare].indexOf(command);
  const reached = (n: number) => phase < 0 || phase >= n;
  const index = command === "next" ? 5 : reached(2) ? 4 : 0;
  const rows = ["parent-malformed", "fix-malformed", "candidate-clean"].slice(
    0,
    reached(4) ? 1 : reached(3) ? 2 : 3,
  );
  const mobile = command === "mobile";
  return (
    view.selected.join() === `agent-${index}` &&
    view.panels.join() === `panel-${index}` &&
    view.theme === reached(1) &&
    view.query === (reached(3) ? "malformed" : "") &&
    view.verdict === (reached(4) ? "FAIL" : "") &&
    view.source === "0" &&
    view.rows.join() === rows.join() &&
    view.open.length === 2 &&
    view.open.every((value) => value === reached(5)) &&
    view.metrics.join() === "1,2 / 3,12.000 s,7" &&
    view.fits &&
    view.width === (mobile ? 390 : 1440) &&
    view.columns === (mobile ? 3 : 6)
  );
}
