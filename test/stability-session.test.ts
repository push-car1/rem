import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  symlinkSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runSession } from "../src/morning-stability.ts";
import { monitor, prepareSession } from "../src/stability-session.ts";
import { calibration, study, type Clock } from "../src/stability-accounting.ts";
import { readNightShift } from "../src/night-shift.ts";
import { dashboard } from "../src/morning-html.ts";
import { markdown, summarize } from "../src/morning.ts";
import { syntheticTrial } from "../src/morning-fixture.ts";
import type { Browser } from "../src/stability-browser.ts";
import type { Command, View } from "../src/stability-page.ts";
import { evidence, hash, reconcile } from "../src/stability-workflow.ts";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rem-stability-unit-"));
});
afterEach(() => rmSync(root, { recursive: true }));

function session() {
  let t = 0;
  const now = () => t;
  const clock: Clock = {
    now,
    boot: now,
    utc: () => Date.UTC(2026, 0, 1) + t,
    wait: async (ms) => {
      t += ms;
    },
  };
  const identity = {
    pid: 23,
    target: "target",
    loader: "page",
    document: "document",
    version: "unit",
  };
  const view: View = {
    selected: ["agent-0"],
    panels: ["panel-0"],
    rows: ["parent-malformed", "fix-malformed", "candidate-clean"],
    metrics: ["1", "2 / 3", "12.000 s", "7"],
    query: "",
    source: "0",
    verdict: "",
    open: [false, false],
    theme: false,
    width: 1440,
    columns: 6,
    nodes: 100,
    fits: true,
  };
  const snapshot = (command: string) => ({
    id: identity.document,
    command,
    view: structuredClone(view),
    latencyMs: 10,
  });
  const observe = vi.fn(async (command: Command) => {
    t += 10;
    switch (command) {
      case "theme":
        view.theme = !view.theme;
        break;
      case "agent":
      case "restore":
        view.selected = ["agent-4"];
        view.panels = ["panel-4"];
        break;
      case "search":
        view.query = "malformed";
        view.rows.pop();
        break;
      case "filter":
        view.verdict = "FAIL";
        view.rows.pop();
        break;
      case "expand":
        view.open = [true, true];
        break;
      case "next":
        view.selected = ["agent-5"];
        view.panels = ["panel-5"];
        break;
      case "mobile":
        view.width = 390;
        view.columns = 3;
        break;
      case "desktop":
        view.width = 1440;
        view.columns = 6;
        break;
    }
    return snapshot(command);
  });
  const measure = vi.fn(async () => {
    t += 5;
    return {
      atMs: t,
      members: [
        { id: 23, type: "browser", pssKiB: 50, rssKiB: 60, cpuTime: 1 },
      ],
      pssKiB: 50,
      rssKiB: 60,
      domNodes: 100,
      heapBytes: 100,
      profileBytes: 0,
    };
  });
  const close = vi.fn(async () => true);
  const browser: Browser = {
    identity,
    baseline: snapshot("ready"),
    observe,
    measure,
    capture: async () => Buffer.from("unit"),
    health: () => {},
    close,
  };
  return { browser, clock, view, observe, measure, close };
}

async function fixture() {
  const s = session();
  const reference = (await prepareSession(s.browser)).at(-1)!;
  const files = evidence(root);
  const run = () =>
    monitor(
      s.browser,
      reference,
      files,
      "unit",
      calibration,
      new AbortController().signal,
      s.clock,
    );
  return { ...s, files, run };
}

// Reuse the simulated browser and virtual clock, never a real study or private directory.
async function reportFixture() {
  const { browser, clock, measure } = session();
  browser.identity.version = "Chrome/123.0";
  browser.measure = async () => {
    const sample = await measure();
    sample.members.push({
      id: 24,
      type: "renderer",
      cpuTime: 1,
      pssKiB: 10,
      rssKiB: 20,
    });
    return { ...sample, pssKiB: 60, rssKiB: 80, heapBytes: null };
  };
  const path = join(root, ".rem-qa", "stability-2GExtT");
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const files = evidence(path);
  const started = new Date(clock.utc()).toISOString();
  const baseline = await prepareSession(browser);
  const manifest = {
    started,
    revision: "9713b196bd9a70cf04a32e833d23e84f46e5bc15",
    mode: "six-hour observation",
    synthetic: true,
    plan: study,
    identity: browser.identity,
    baseline,
  };
  files.create("manifest.json", JSON.stringify(manifest));
  files.create("errors.jsonl", "");
  const result = await monitor(
    browser,
    baseline.at(-1)!,
    files,
    hash(manifest),
    study,
    new AbortController().signal,
    clock,
  );
  const summary = {
    ...result,
    started,
    ended: new Date(clock.utc()).toISOString(),
    mode: manifest.mode,
    clean: true,
    setupMs: 50,
    finalizationMs: 0,
  };
  files.create("summary.json", JSON.stringify(summary));
  return { path, summary, manifest };
}

test("Night Shift derives independent offline charts and counts from verified observations", async () => {
  const { path } = await reportFixture();
  const snapshot = () =>
    readdirSync(path).map((name) => statSync(join(path, name)).mtimeMs);
  const before = snapshot();
  const night = readNightShift(root);
  expect(night).toMatchObject({
    active: 6,
    checkpoints: 38,
    late: 0,
    missed: 0,
    latency: { count: 10, median: 10 },
  });
  const digest = summarize({ findings: [syntheticTrial()], warnings: [] });
  const html = dashboard(digest, night);
  for (const view of [html, markdown(digest, night)]) {
    for (const text of [
      "Night Shift Stability Report",
      "6 hours",
      "37/37",
      "6/6",
      "10.00 ms median",
      "Shutdown: clean",
      "0 missed · 0 late",
      "2 / 3",
      "12.000 s",
    ])
      expect(view).toContain(text);
    expect(view.split("<script>")[0]).not.toMatch(
      /stability-2GExtT|NaN|Infinity|undefined/,
    );
  }
  expect(html.match(/class="assessment"/g)).toHaveLength(6);
  expect(html.match(/class="sample"/g)).toHaveLength(31);
  expect(html.match(/class="missing"/g)).toHaveLength(38);
  expect(html).toContain("0/37 readings");
  expect(html).not.toMatch(/<script[^>]*src=|<link |https?:\/\/|\bfetch\(/);
  expect(dashboard(digest)).not.toContain("Night Shift");
  expect(snapshot()).toEqual(before);
});

test("Night Shift rejects incomplete, altered or linked study inputs and never creates missing state", async () => {
  expect(readNightShift(root)).toBeNull();
  expect(readdirSync(root)).toEqual([]);
  const { path, summary, manifest } = await reportFixture();
  expect(readNightShift(root)).not.toBeNull();
  for (const [file, changes] of [
    [
      "summary.json",
      [
        { ...summary, active: 0 },
        { ...summary, clean: false },
        { ...summary, latency: null },
        { ...summary, times: { ...summary.times, windowMs: 0 } },
        { ...summary, verdict: "FAIL" },
      ],
    ],
    [
      "manifest.json",
      [
        { ...manifest, revision: "other" },
        { ...manifest, plan: calibration },
        {
          ...manifest,
          identity: { ...manifest.identity, document: "changed" },
        },
      ],
    ],
    ["errors.jsonl", [{ error: "fixture" }]],
    ["sample-3.png", ["altered"]],
    ["checkpoints.jsonl", [{}]],
    ["observations.jsonl", [{}]],
  ] as const) {
    const name = join(path, file);
    const original = readFileSync(name);
    for (const change of changes) {
      writeFileSync(name, JSON.stringify(change));
      expect(readNightShift(root), file).toBeNull();
    }
    writeFileSync(name, original);
  }
  rmSync(join(path, "sample-0.png"));
  symlinkSync("sample-3.png", join(path, "sample-0.png"));
  expect(readNightShift(root)).toBeNull();
});

test("Omega checkpoints bind measured observations and actual intervals without spending the study duration", async () => {
  const { run, files } = await fixture();
  const summary = await run();
  expect(summary).toMatchObject({
    verdict: "PASS",
    measured: 5,
    active: 3,
    late: 0,
    missed: [],
    unattempted: 0,
  });
  expect(summary.times.ms).toEqual({
    active: 60,
    resource: 20,
    idle: 19920,
    gap: 0,
    overhead: 0,
  });
  expect(summary.times.afterWindowMs).toMatchObject({
    active: 50,
    resource: 5,
  });
  const observations = files.read("observations.jsonl");
  expect(observations.map((r) => r.elapsed)).toEqual([
    0, 5000, 10000, 15000, 20000,
  ]);
  expect(files.read("checkpoints.jsonl")).toHaveLength(6);
  expect(observations[1].readings).toEqual([]);
  expect(observations[2].readings[0].command).toBe("inspect");
  const ids = observations.map((o) => o.id);
  expect(() => reconcile(files, "wrong", ids)).toThrow("chain");
  const image = join(root, "sample-2.png");
  writeFileSync(image, "altered");
  expect(() => reconcile(files, summary.runId!, ids)).toThrow(
    "Screenshot mismatch",
  );
  writeFileSync(image, "unit");
  observations[2].readings[0].view.query = "not observed";
  writeFileSync(
    join(root, "observations.jsonl"),
    observations.map((o) => JSON.stringify(o)).join("\n"),
  );
  expect(() => reconcile(files, summary.runId!, ids)).toThrow("mismatch");
});

test("late wakeups checkpoint a missing slot without collecting catch-up data", async () => {
  const { clock, run, measure, files } = await fixture();
  const wait = clock.wait;
  clock.wait = async (ms, signal) => {
    clock.wait = wait;
    await wait(ms + 6100, signal);
  };
  expect(await run()).toMatchObject({
    verdict: "INCONCLUSIVE",
    late: 1,
    measured: 4,
    missed: [1],
  });
  expect(measure).toHaveBeenCalledTimes(4);
  const missed = files.read("observations.jsonl")[1];
  expect(missed.status).toBe("MISSED");
  expect(missed.resource).toBeUndefined();
});

test.each(["state", "identity"])(
  "detects %s loss before interacting again",
  async (kind) => {
    const { clock, run, view, browser, observe } = await fixture();
    const wait = clock.wait;
    clock.wait = async (ms, signal) => {
      if (kind === "state") view.query = "";
      else browser.identity.document = "reloaded";
      await wait(ms, signal);
    };
    const summary = await run();
    expect(summary.verdict).toBe("FAIL");
    expect(summary.unattempted).toBe(2);
    expect(observe.mock.calls.at(-1)).toEqual(["inspect"]);
    expect(observe).not.toHaveBeenCalledWith("next");
  },
);

test("resource limit aborts retain evidence and leave later slots unattempted", async () => {
  const { run, measure, files } = await fixture();
  const normal = await measure();
  measure.mockResolvedValueOnce({ ...normal, pssKiB: 2 * 1024 * 1024 });
  const result = await run();
  expect(result).toMatchObject({ verdict: "ABORTED", unattempted: 4 });
  expect(files.read("observations.jsonl")[0].verdict).toBe("ABORTED");
});

test.each(["setup", "browser", "shutdown"])(
  "%s errors cannot produce a passing summary and cleanup runs once",
  async (kind) => {
    const { browser, close, measure } = session();
    if (kind === "setup") browser.baseline.view.fits = false;
    if (kind === "browser")
      measure.mockRejectedValueOnce(new Error("pipe unavailable"));
    if (kind === "shutdown") close.mockResolvedValue(false);
    const result = await runSession(
      root,
      { ...calibration, count: 1, active: [0] },
      "unit",
      async () => browser,
    );
    expect(result).toBe("ABORTED");
    expect(close).toHaveBeenCalledOnce();
    const summary = JSON.parse(
      readFileSync(join(root, "summary.json"), "utf8"),
    );
    expect(summary.error).toBeTruthy();
    expect(summary.clean).toBe(kind !== "shutdown");
    for (const file of readdirSync(root))
      expect(statSync(join(root, file)).mode & 0o777).toBe(0o600);
  },
);
