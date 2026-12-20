import { setTimeout as wait } from "node:timers/promises";
import { uptime } from "node:os";

export const calibration = {
  intervalMs: 5000,
  lateMs: 500,
  count: 5,
  active: [0, 2, 4],
};
export const study = {
  intervalMs: 600000,
  lateMs: 60000,
  count: 37,
  active: [0, 3, 6, 12, 24, 36],
};
export type Plan = typeof calibration;

// A single monotonic origin avoids accumulating workflow/measurement time as drift.
// Linux uptime includes host suspension; performance.now() does not.
export const clock = {
  now: () => performance.now(),
  boot: () => uptime() * 1000,
  utc: () => Date.now(),
  wait: (ms: number, signal: AbortSignal) => wait(ms, undefined, { signal }),
};
export type Clock = typeof clock;
export type Span = {
  start: number;
  end: number;
  kind: "active" | "resource" | "gap" | "idle";
};

export function timing(plan: Plan, index: number, elapsedMs: number) {
  const dueMs = index * plan.intervalMs;
  const delayMs = elapsedMs - dueMs;
  const status =
    delayMs >= plan.intervalMs
      ? "MISSED"
      : delayMs > plan.lateMs
        ? "LATE"
        : "ON_TIME";
  return { dueMs, delayMs, status } as const;
}

// Gaps take precedence. Do not attribute a suspend or a missed slot to idle
// testing, and do not count the final observation's overrun inside the window.
export function account(spans: Span[], windowMs: number, elapsedMs: number) {
  const end = Math.min(windowMs, elapsedMs);
  const boundaries = [
    ...new Set([0, end, elapsedMs, ...spans.flatMap((s) => [s.start, s.end])]),
  ]
    .filter((t) => t >= 0 && t <= elapsedMs)
    .sort((a, b) => a - b);
  const ms = { active: 0, resource: 0, gap: 0, idle: 0, overhead: 0 };
  const tail = { ...ms };
  for (let i = 1; i < boundaries.length; i++) {
    const start = boundaries[i - 1]!,
      stop = boundaries[i]!;
    const matches = spans.filter((s) => s.start <= start && s.end >= stop);
    const kind =
      matches.find((s) => s.kind === "gap")?.kind ?? matches[0]?.kind;
    if (stop <= end) ms[kind ?? "overhead"] += stop - start;
    else tail[kind ?? "overhead"] += stop - start;
  }
  return { windowMs: end, ms, afterWindowMs: tail, elapsedMs };
}

export function timeline(time: Clock) {
  const origin = time.now(),
    boot = time.boot(),
    utc = time.utc();
  const spans: Span[] = [];
  let suspended = 0;
  function elapsed() {
    const active = time.now() - origin;
    const delta = time.boot() - boot - active;
    if (delta - suspended > 100) {
      spans.push({
        start: active + suspended,
        end: active + delta,
        kind: "gap",
      });
      suspended = delta;
    }
    return active + suspended;
  }
  async function measure<T>(
    kind: "active" | "resource" | "idle",
    run: () => Promise<T>,
  ) {
    const start = elapsed();
    try {
      return await run();
    } finally {
      const end = elapsed();
      spans.push({ kind, start, end });
    }
  }
  return { spans, elapsed, utc, measure };
}

export function latencySummary(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2
      ? sorted[middle]!
      : (sorted[middle - 1]! + sorted[middle]!) / 2;
  return {
    count: sorted.length,
    median,
    max: sorted.at(-1)!,
    p95:
      sorted.length >= 20 ? sorted[Math.ceil(sorted.length * 0.95) - 1] : null,
    within500: sorted.filter((v) => v <= 500).length / sorted.length,
  };
}
