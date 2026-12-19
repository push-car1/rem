import { expect, test, vi } from "vitest";
import {
  behavior,
  bindAgents,
  bindFilters,
  bindPage,
  bindAudio,
} from "../src/morning-controls.ts";

test("the offline script embeds the same directly callable control handlers", () => {
  for (const bind of [bindAgents, bindFilters, bindPage, bindAudio]) {
    expect(behavior).toContain(`(${bind.toString()})`);
  }
});

test("changing receipt retains the current filters and clearing restores only its own rows", () => {
  const rows = ["0", "1", "1"].map((source, i) => ({
    dataset: { source, verdict: i === 2 ? "PASS" : "FAIL" },
    textContent: "Malformed",
    hidden: false,
  }));
  const source = { value: "0", onchange: vi.fn() };
  const query = { value: " malformed ", oninput: vi.fn(), focus: vi.fn() };
  const verdict = { value: "FAIL" };
  const clear = { onclick: vi.fn() };
  const matches = { textContent: "" };
  bindFilters({ rows, source, verdict, query, clear, matches });
  expect(rows.map((r) => r.hidden)).toEqual([false, true, true]);
  source.value = "1";
  source.onchange();
  expect(rows.map((r) => r.hidden)).toEqual([true, false, true]);
  expect(matches.textContent).toBe("1 check shown");
  clear.onclick();
  expect(rows.map((r) => r.hidden)).toEqual([true, false, false]);
  expect(query.focus).toHaveBeenCalledOnce();
});

// Exercise handlers with local controls only, no browser services.
function consoleFixture() {
  const button = () => ({
    hidden: true,
    textContent: "",
    onclick: () => {},
    focus: vi.fn(),
  });
  const controls = {
    theme: button(),
    print: button(),
    audio: button(),
    read: button(),
    pause: button(),
    stop: button(),
    brief: { textContent: "Fixture briefing" },
  };
  const events = new Map<string, () => void>();
  const listen = (name: string, handler: () => void) =>
    events.set(name, handler);
  const details = [{ open: true }, { open: false }];
  const remote = { lang: "en-US", localService: false };
  const synth = {
    getVoices: vi.fn(() => [remote]),
    addEventListener: listen,
    speak: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    cancel: vi.fn(),
  };
  class SpeechSynthesisUtterance {
    constructor(readonly text: string) {}
  }
  const document = {
    getElementById: (id: keyof typeof controls) => controls[id],
    querySelectorAll: (selector: string) =>
      selector === "details:not([open])" ? details.filter((d) => !d.open) : [],
  } as unknown as Document;
  const window = {
    addEventListener: listen,
    speechSynthesis: synth,
    SpeechSynthesisUtterance,
  } as unknown as Window & typeof globalThis;
  bindPage(document, window);
  bindAudio(document, window);
  return { controls, events, details, synth, remote };
}

test("briefing requires a local English voice and supports pause, resume and stop", () => {
  const { controls, events, synth, remote } = consoleFixture();
  expect(controls.audio.hidden).toBe(true);
  controls.read.onclick();
  expect(synth.speak).not.toHaveBeenCalled();
  const voice = { lang: "en-GB", localService: true };
  synth.getVoices.mockReturnValue([
    remote,
    { lang: "fr", localService: true },
    voice,
  ]);
  events.get("voiceschanged")!();
  expect(controls.audio.hidden).toBe(false);
  controls.read.onclick();
  const line = synth.speak.mock.calls[0]![0];
  expect(line.voice).toBe(voice);
  expect(line.text).toBe(controls.brief.textContent);
  controls.pause.onclick();
  expect(synth.pause).toHaveBeenCalledOnce();
  expect(controls.pause.textContent).toBe("Resume");
  controls.pause.onclick();
  expect(synth.resume).toHaveBeenCalledOnce();
  controls.stop.onclick();
  expect(synth.cancel).toHaveBeenCalledOnce();
  expect(controls.read.hidden).toBe(false);
  controls.read.onclick();
  line.onend(); // A delayed completion must not stop the next reading.
  expect(controls.read.hidden).toBe(true);
  synth.speak.mock.calls[1]![0].onerror();
  expect(controls.read.hidden).toBe(false);
});

test("printing expands every disclosure and restores only previously closed evidence", () => {
  const { details, events } = consoleFixture();
  events.get("beforeprint")!();
  events.get("beforeprint")!();
  expect(details.map((d) => d.open)).toEqual([true, true]);
  events.get("afterprint")!();
  expect(details.map((d) => d.open)).toEqual([true, false]);
});
