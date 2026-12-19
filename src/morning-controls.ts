// Self-contained handlers: QA calls them directly; the offline report embeds
// these same definitions. Never interpolate report data into the script.
type Agent = {
  focus(): void;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  onclick?: () => void;
  onkeydown: (event: Pick<KeyboardEvent, "key" | "preventDefault">) => void;
};
export function bindAgents(
  agents: Agent[],
  panel: (id: string) => { hidden: boolean },
) {
  function selectAgent(active: Agent) {
    for (const agent of agents) {
      const current = agent === active;
      agent.setAttribute("aria-pressed", String(current));
      panel(agent.getAttribute("aria-controls")!).hidden = !current;
    }
  }
  agents.forEach((agent, i) => {
    agent.onclick = () => selectAgent(agent);
    agent.onkeydown = (event) => {
      const keys: Record<string, number> = {
        ArrowLeft: i - 1,
        ArrowRight: i + 1,
        Home: 0,
        End: agents.length - 1,
      };
      const next = keys[event.key];
      if (typeof next !== "number") return;
      event.preventDefault();
      const target = agents[(next + agents.length) % agents.length]!;
      target.focus();
      selectAgent(target);
    };
  });
  if (agents[0]) selectAgent(agents[0]);
}

type Choice = { value: string; onchange?: () => void };
type Filters = {
  rows: {
    dataset: { source: string; verdict: string };
    textContent: string;
    hidden: boolean;
  }[];
  source: Choice;
  verdict: Choice;
  query: { value: string; oninput: () => void; focus(): void };
  clear: { onclick: () => void };
  matches: { textContent: string };
};
export function bindFilters({
  rows,
  source,
  verdict,
  query,
  clear,
  matches,
}: Filters) {
  function filter() {
    const term = query.value.trim().toLowerCase();
    let count = 0;
    for (const row of rows) {
      const visible =
        row.dataset.source === source.value &&
        (!verdict.value || row.dataset.verdict === verdict.value) &&
        row.textContent.toLowerCase().includes(term);
      row.hidden = !visible;
      if (visible) count++;
    }
    matches.textContent = count
      ? count + (count === 1 ? " check shown" : " checks shown")
      : "No matching checks";
  }
  query.oninput = source.onchange = verdict.onchange = filter;
  clear.onclick = () => {
    query.value = verdict.value = "";
    filter();
    query.focus();
  };
  filter();
}

export function bindPage(document: Document, window: Window) {
  const byId = (id: string) => document.getElementById(id)!;
  const theme = byId("theme");
  theme.onclick = () => {
    const light = document.documentElement.classList.toggle("sunrise");
    theme.setAttribute("aria-pressed", String(light));
    byId("theme-name").textContent = light ? "Midnight" : "Sunrise";
  };
  const expand = byId("expand");
  const details = Array.from(
    document.querySelectorAll<HTMLDetailsElement>("#evidence details"),
  );
  if (expand) {
    expand.onclick = () => {
      const open = details.some((item) => !item.open);
      for (const item of details) item.open = open;
    };
    for (const item of details)
      item.addEventListener("toggle", () => {
        expand.textContent = details.every((d) => d.open)
          ? "Collapse evidence"
          : "Expand evidence";
      });
  }
  // Print all original receipt rows, irrespective of filters, then restore disclosure state.
  let closed: HTMLDetailsElement[] | undefined;
  window.addEventListener("beforeprint", () => {
    closed ??= Array.from(
      document.querySelectorAll<HTMLDetailsElement>("details:not([open])"),
    );
    for (const item of closed) item.open = true;
  });
  window.addEventListener("afterprint", () => {
    for (const item of closed ?? []) item.open = false;
    closed = undefined;
  });
  byId("print").onclick = () => window.print();
}

export function bindAudio(
  document: Document,
  window: Window & typeof globalThis,
) {
  const synth = window.speechSynthesis;
  if (!synth || !window.SpeechSynthesisUtterance) return;
  const byId = (id: string) => document.getElementById(id)!;
  const local = () =>
    synth
      .getVoices()
      .find((v) => v.localService === true && /^en(-|$)/i.test(v.lang));
  const play = byId("read"),
    pause = byId("pause"),
    stop = byId("stop");
  let line: SpeechSynthesisUtterance | null = null;
  function update() {
    byId("audio").hidden = !line && !local();
    play.hidden = !!line;
    pause.hidden = stop.hidden = !line;
  }
  function finish(current: SpeechSynthesisUtterance | null) {
    if (line !== current) return;
    const restore =
      document.activeElement === pause || document.activeElement === stop;
    line = null;
    update();
    if (restore) play.focus();
  }
  synth.addEventListener("voiceschanged", update);
  update();
  play.onclick = () => {
    const voice = local();
    if (!voice || line) return update();
    const utterance = new window.SpeechSynthesisUtterance(
      byId("brief").textContent,
    );
    utterance.voice = voice;
    utterance.lang = voice.lang;
    utterance.onend = utterance.onerror = () => finish(utterance);
    line = utterance;
    pause.textContent = "Pause";
    update();
    pause.focus();
    synth.speak(utterance);
  };
  pause.onclick = () => {
    if (pause.textContent === "Pause") {
      synth.pause();
      pause.textContent = "Resume";
    } else {
      synth.resume();
      pause.textContent = "Pause";
    }
  };
  stop.onclick = () => {
    const current = line;
    synth.cancel();
    if (synth.paused) synth.resume();
    finish(current);
  };
}

export const behavior = `
'use strict';
const byId = id => document.getElementById(id);
(${bindAgents})(Array.from(document.querySelectorAll('.agent')), byId);
if (byId('results')) {
  (${bindFilters})({
    rows: Array.from(document.querySelectorAll('#results tbody tr')),
    source: byId('source'), verdict: byId('verdict'), query: byId('query'),
    clear: byId('clear'), matches: byId('matches')
  });
}
(${bindPage})(document, window);
(${bindAudio})(document, window);
`.replaceAll("\r\n", "\n");
