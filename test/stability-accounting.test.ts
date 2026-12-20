import { expect, test } from "vitest";
import {
  account,
  calibration,
  latencySummary,
  study,
  timeline,
  timing,
} from "../src/stability-accounting.ts";
import {
  cpuPercent,
  resources,
  type Sample,
} from "../src/stability-resources.ts";
import { supervised } from "../src/morning-stability.ts";

test("explicit interactive modes are bounded and never default to a long run", () => {
  for (const args of [[], ["--supervised-calibration", "1"], ["--background"]])
    expect(() => supervised(args, true)).toThrow("interactive");
  expect(() => supervised(["--supervised-six-hours"], false)).toThrow(
    "interactive",
  );
  expect(supervised(["--supervised-calibration"], true)).toBe(calibration);
  expect((calibration.count - 1) * calibration.intervalMs).toBe(20000);
  expect(study.count).toBe(37);
  expect(study.active.map((i) => (i * study.intervalMs) / 60000)).toEqual([
    0, 30, 60, 120, 240, 360,
  ]);
});

test("fixed deadlines distinguish late and missed observations, even after a long delay", () => {
  expect(timing(study, 1, 660000).status).toBe("ON_TIME");
  expect(timing(study, 1, 660001).status).toBe("LATE");
  expect(timing(study, 1, 1200000).status).toBe("MISSED");
  expect(timing(study, 2, 1200000)).toEqual({
    dueMs: 1200000,
    delayMs: 0,
    status: "ON_TIME",
  });
});

test("accounting clips work at the endpoint, separates overhead and never double counts overlapping gaps", () => {
  const result = account(
    [
      { kind: "active", start: 0, end: 5 },
      { kind: "resource", start: 5, end: 10 },
      { kind: "idle", start: 12, end: 100 },
      { kind: "gap", start: 8, end: 18 },
      { kind: "gap", start: 14, end: 20 },
      { kind: "active", start: 100, end: 120 },
    ],
    110,
    122,
  );
  expect(result.ms).toEqual({
    active: 15,
    resource: 3,
    idle: 80,
    gap: 12,
    overhead: 0,
  });
  expect(result.afterWindowMs).toEqual({
    active: 10,
    resource: 0,
    idle: 0,
    gap: 0,
    overhead: 2,
  });
  expect(account([], 1000, 12).windowMs).toBe(12);
});

test("suspension is a gap, not idle coverage, independent of UTC changes", async () => {
  let t = 0,
    boot = 0,
    wall = 0;
  const timer = timeline({
    now: () => t,
    boot: () => boot,
    utc: () => wall,
    wait: async () => {},
  });
  await timer.measure("idle", async () => {
    t += 250;
    boot += 2250;
    wall -= 80000;
  });
  expect(timer.elapsed()).toBe(2250);
  expect(account(timer.spans, 2250, 2250).ms).toMatchObject({
    idle: 250,
    gap: 2000,
  });
});

test("resources require a live renderer, preserve missing memory and avoid invalid CPU deltas", () => {
  const browser = { id: 1, type: "browser", cpuTime: 1 };
  const renderer = { id: 2, type: "renderer", cpuTime: 0.5 };
  const memory = (pid: number) => ({
    pssKiB: pid === 1 ? 20 : null,
    rssKiB: 80,
  });
  expect(() => resources([browser], memory)).toThrow("missing");
  const sample: Sample = {
    ...resources([browser, renderer], memory),
    atMs: 500,
    heapBytes: null,
    domNodes: null,
    profileBytes: null,
  };
  expect(sample.pssKiB).toBeNull();
  expect(sample.rssKiB).toBe(160);
  expect(cpuPercent(undefined, sample)).toBeNull();
  expect(cpuPercent(sample, sample)).toBeNull();
  const next = {
    ...sample,
    atMs: 2500,
    ...resources([{ ...browser, cpuTime: 1.5 }, renderer], memory),
  };
  expect(cpuPercent(sample, next)).toBe(25);
  expect(
    cpuPercent(sample, { ...next, members: next.members.slice(1) }),
  ).toBeNull();
  expect(
    cpuPercent(sample, {
      ...next,
      ...resources([browser, { ...renderer, id: 3 }], memory),
    }),
  ).toBeNull();
});

test("latency statistics do not invent a percentile from short samples", () => {
  expect(latencySummary([])).toBeNull();
  expect(latencySummary([12, 10, 600, 20])).toEqual({
    median: 16,
    max: 600,
    count: 4,
    p95: null,
    within500: 0.75,
  });
  expect(latencySummary(Array.from({ length: 20 }, (_, i) => i + 1))?.p95).toBe(
    19,
  );
});
