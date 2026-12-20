import { isDeepStrictEqual } from "node:util";
import {
  account,
  clock,
  latencySummary,
  timeline,
  timing,
  type Clock,
  type Plan,
} from "./stability-accounting.ts";
import { SessionFailure, type Browser } from "./stability-browser.ts";
import {
  exercise,
  matchesView,
  prepare,
  type Reading,
} from "./stability-page.ts";
import { cpuPercent, type Sample } from "./stability-resources.ts";
import { observeSteps, type Evidence } from "./stability-workflow.ts";

export async function prepareSession(browser: Browser) {
  const readings = [browser.baseline];
  if (!matchesView(browser.baseline.view, "ready"))
    throw new Error("Initial fixture rendering mismatch");
  for (const command of prepare) {
    const reading = await browser.observe(command);
    if (!matchesView(reading.view, command))
      throw new Error(`Fixture preparation failed: ${command}`);
    readings.push(reading);
  }
  return readings;
}

export function retained(reference: Reading, current: Reading) {
  return (
    current.id === reference.id &&
    isDeepStrictEqual(current.view, reference.view)
  );
}

export async function monitor(
  browser: Browser,
  reference: Reading,
  files: Evidence,
  manifestHash: string,
  plan: Plan,
  signal: AbortSignal,
  time: Clock = clock,
) {
  const timer = timeline(time);
  const windowMs = (plan.count - 1) * plan.intervalMs;
  let previous: Sample | undefined;
  let highCpu = false;
  const latencies: number[] = [];
  const memory: Sample[] = [];
  const rendererChanges: number[] = [];
  const unavailable: string[] = [];
  let aborted: string | undefined;
  const missed: number[] = [];
  let late = 0,
    active = 0,
    measured = 0;
  let failure: string | undefined;
  const iso = () => new Date(time.utc()).toISOString();
  async function sample(index: number) {
    const due = index * plan.intervalMs;
    let remaining = due - timer.elapsed();
    while (remaining > 0) {
      await timer.measure("idle", () =>
        time.wait(Math.ceil(remaining), signal),
      );
      remaining = due - timer.elapsed();
    }
    signal.throwIfAborted();
    browser.health();
    const elapsed = timer.elapsed();
    const slot = timing(plan, index, elapsed);
    const observation = {
      ...slot,
      scheduled: new Date(timer.utc + due).toISOString(),
      started: iso(),
      elapsed,
      identity: browser.identity,
    };
    if (slot.status === "MISSED") {
      missed.push(index);
      timer.spans.push({ kind: "gap", start: due, end: due + plan.intervalMs });
      return { ...observation, verdict: "INCONCLUSIVE", ended: iso() };
    }
    if (slot.status === "LATE") late++;
    const resource = await timer.measure("resource", browser.measure);
    const cpu = cpuPercent(previous, resource);
    const renderers = (s: Sample) =>
      s.members
        .filter((p) => p.type === "renderer")
        .map((p) => p.id)
        .sort((a, b) => a - b);
    if (
      previous &&
      !isDeepStrictEqual(renderers(previous), renderers(resource))
    )
      rendererChanges.push(index);
    if (previous && cpu === null) unavailable.push(`sample${index}: CPU delta`);
    for (const name of [
      "heapBytes",
      "domNodes",
      "profileBytes",
      "pssKiB",
      "rssKiB",
    ] as const) {
      if (resource[name] === null) unavailable.push(`sample${index}: ${name}`);
    }
    previous = resource;
    const kib = resource.pssKiB ?? resource.rssKiB;
    const readings: Reading[] = [];
    let screenshot: ReturnType<Evidence["snapshot"]> | undefined;
    let stop: string | undefined;
    if (kib === null) stop = "Browser memory unavailable";
    else if (kib > 1.5 * 1024 * 1024) stop = "Memory ceiling exceeded";
    else memory.push(resource);
    if (highCpu && cpu !== null && cpu > 25)
      stop = "Sustained CPU limit exceeded";
    highCpu = cpu !== null && cpu > 25;
    if (timer.elapsed() - elapsed > 10000)
      stop = "Resource sampling deadline exceeded";
    if (!stop && plan.active.includes(index)) {
      await timer.measure("active", async () => {
        // Observe first: never overwrite a retention failure with a reset.
        const initial = await browser.observe("inspect");
        readings.push(initial);
        if (!retained(reference, initial)) {
          failure = "State or document changed during inactivity";
          return;
        }
        if (index > 0)
          for (const command of exercise) {
            const reading = await browser.observe(command);
            readings.push(reading);
            if (
              reading.id !== reference.id ||
              !matchesView(reading.view, command)
            ) {
              failure = `Unexpected ${command} state`;
              return;
            }
            if (command === "next" || command === "restore") {
              if (
                reading.latencyMs === null ||
                !Number.isFinite(reading.latencyMs) ||
                reading.latencyMs < 0
              ) {
                stop = "Interaction latency unavailable";
                return;
              }
              latencies.push(reading.latencyMs);
            }
          }
        if (!retained(reference, readings.at(-1)!))
          failure = "State not restored after viewport change";
        screenshot = files.snapshot(index, await browser.capture());
        active++;
      });
    }
    measured++;
    browser.health();
    const elapsedMs = timer.elapsed() - elapsed;
    if (elapsedMs > 60000) stop = "Observation deadline exceeded";
    const verdict = failure ? "FAIL" : stop ? "ABORTED" : "PASS";
    aborted = stop;
    return {
      ...observation,
      resource,
      cpu,
      readings,
      screenshot,
      verdict,
      reason: failure ?? stop,
      elapsedMs,
      ended: iso(),
    };
  }
  let runId: string | undefined;
  let error: string | undefined;
  try {
    runId = await observeSteps(files, plan.count, manifestHash, async (i) => {
      try {
        if (failure || aborted) throw new Error(failure ?? aborted);
        return await sample(i);
      } catch (e) {
        const cause = signal.aborted ? signal.reason : e;
        error =
          cause instanceof Error ? cause.message : "Measurement unavailable";
        if (cause instanceof SessionFailure) failure = error;
        throw e;
      }
    });
    browser.health();
  } catch (e) {
    error ??= e instanceof Error ? e.message : "Observation stopped";
  }
  const times = account(timer.spans, windowMs, timer.elapsed());
  const latency = latencySummary(latencies);
  const basis = memory.every((m) => m.pssKiB !== null) ? "pssKiB" : "rssKiB";
  const sizes = memory.map((m) => m[basis]);
  const initial = sizes[0];
  const growth =
    sizes.length >= 3 &&
    initial != null &&
    sizes
      .slice(-2)
      .every(
        (m) => m !== null && m > Math.max(initial * 1.25, initial + 51200),
      );
  const first = latencySummary(latencies.slice(0, 4));
  const last = latencySummary(latencies.slice(-4));
  const slowdown =
    latencies.length >= 8 &&
    !!first &&
    !!last &&
    last.median > first.median * 2 &&
    last.median - first.median >= 100;
  const gaps = times.ms.gap > 0 || times.afterWindowMs.gap > 0;
  const complete =
    active === plan.active.length &&
    !gaps &&
    !missed.length &&
    !growth &&
    !slowdown &&
    latency;
  let verdict = "PASS";
  if (latency && (latency.within500 < 0.95 || latency.max > 2000))
    failure ??= "Interaction latency threshold exceeded";
  if (failure || signal.reason instanceof SessionFailure) verdict = "FAIL";
  else if (aborted || error || !runId) verdict = "ABORTED";
  else if (!complete) verdict = "INCONCLUSIVE";
  return {
    runId,
    verdict,
    reason: failure ?? aborted ?? error,
    unavailable,
    rendererChanges,
    basis,
    slowdown,
    measured,
    active,
    late,
    missed,
    unattempted: plan.count - measured - missed.length,
    latency,
    growth,
    times,
    spans: timer.spans,
  };
}
