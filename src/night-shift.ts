import { createHash } from "node:crypto";
import { userInfo } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { privateDir } from "./morning-evidence.ts";
import { readRegular } from "./paths.ts";
import {
  account,
  latencySummary,
  study,
  timing,
  type Span,
} from "./stability-accounting.ts";
import {
  exercise,
  matchesView,
  prepare,
  type Reading,
} from "./stability-page.ts";
import { cpuPercent, type Sample } from "./stability-resources.ts";
import { hash, reconcile } from "./stability-workflow.ts";

// Select the reviewed study, never a calibration or whichever directory is newest.
const revision = "9713b196bd9a70cf04a32e833d23e84f46e5bc15";
const windowMs = (study.count - 1) * study.intervalMs;

type Observation = ReturnType<typeof timing> & {
  scheduled: string;
  started: string;
  ended: string;
  elapsed: number;
  elapsedMs: number;
  identity: { pid: number; document: string; version: string };
  verdict: string;
  resource: Sample;
  cpu: number | null;
  readings: Reading[];
  screenshot?: { file: string; sha256: string };
};

function requireStudy(ok: unknown): asserts ok {
  if (!ok) throw new Error("Unverified stability study");
}
function timestamp(value: string) {
  requireStudy(new Date(value).toISOString() === value);
  return Date.parse(value);
}
function nonnegative(n: unknown): asserts n is number {
  requireStudy(typeof n === "number" && Number.isFinite(n) && n >= 0);
}
function validateResource(row: Observation, previous?: Sample) {
  const sample = row.resource;
  nonnegative(sample.atMs);
  requireStudy(!previous || previous.atMs < sample.atMs);
  requireStudy(
    sample.members.some(
      (p) => p.type === "browser" && p.id === row.identity.pid,
    ),
  );
  const renderers = sample.members
    .filter((p) => p.type === "renderer")
    .map((p) => p.id)
    .sort((a, b) => a - b);
  requireStudy(
    renderers.length &&
      new Set(sample.members.map((p) => p.id)).size === sample.members.length,
  );
  for (const member of sample.members) nonnegative(member.cpuTime);
  for (const key of ["pssKiB", "rssKiB"] as const) {
    const values = sample.members.map((p) => p[key]);
    const total = values.includes(null)
      ? null
      : values.reduce<number>((sum, v) => sum + v!, 0);
    requireStudy(total === sample[key]);
  }
  for (const value of [
    sample.pssKiB,
    sample.rssKiB,
    sample.heapBytes,
    sample.profileBytes,
    sample.domNodes,
    row.cpu,
  ]) {
    if (value !== null) nonnegative(value);
  }
  const memory = sample.pssKiB ?? sample.rssKiB;
  requireStudy(memory !== null && memory <= 1.5 * 1024 * 1024);
  requireStudy(cpuPercent(previous, sample) === row.cpu);
  return renderers;
}

function validateReadings(row: Observation, index: number, baseline: Reading) {
  if (!study.active.includes(index)) {
    requireStudy(!row.screenshot && row.readings.length === 0);
    return [];
  }
  requireStudy(row.screenshot?.file === `sample-${index}.png`);
  const commands = index === 0 ? ["inspect"] : ["inspect", ...exercise];
  requireStudy(
    isDeepStrictEqual(
      commands,
      row.readings.map((r) => r.command),
    ),
  );
  requireStudy(
    isDeepStrictEqual(row.readings[0]?.view, baseline.view) &&
      isDeepStrictEqual(row.readings.at(-1)?.view, baseline.view),
  );
  return row.readings.flatMap((r) => {
    requireStudy(r.id === baseline.id && matchesView(r.view, r.command));
    if (r.command !== "next" && r.command !== "restore") return [];
    nonnegative(r.latencyMs);
    return [r.latencyMs];
  });
}

function validateTimes(spans: Span[], elapsed: number, rows: Observation[]) {
  nonnegative(elapsed);
  requireStudy(elapsed >= windowMs && spans.length <= study.count * 4);
  let end = 0;
  for (const span of spans) {
    nonnegative(span.start);
    nonnegative(span.end);
    requireStudy(
      ["idle", "resource", "active"].includes(span.kind) &&
        span.start >= end &&
        span.end >= span.start &&
        span.end <= elapsed,
    );
    end = span.end;
  }
  for (const [i, row] of rows.entries()) {
    const work = spans.filter(
      (s) => s.start >= row.elapsed && s.end <= row.elapsed + row.elapsedMs,
    );
    requireStudy(
      isDeepStrictEqual(
        work.map((s) => s.kind),
        study.active.includes(i) ? ["resource", "active"] : ["resource"],
      ),
    );
  }
  requireStudy(
    spans.filter((s) => s.kind !== "idle").length ===
      rows.length + study.active.length,
  );
  return account(spans, windowMs, elapsed);
}

function load(root: string) {
  const bytes = (file: string) =>
    readRegular(
      join(root, file),
      (s) =>
        s.uid === process.getuid?.() &&
        !(s.mode & 0o077) &&
        s.size <= 2_000_000,
    );
  const json = (file: string) => JSON.parse(bytes(file).toString("utf8"));
  const lines = (file: string) =>
    bytes(file)
      .toString("utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  const manifest = json("manifest.json");
  const summary = json("summary.json");
  requireStudy(
    manifest.revision === revision &&
      manifest.synthetic === true &&
      manifest.mode === "six-hour observation" &&
      isDeepStrictEqual(manifest.plan, study),
  );
  requireStudy(
    summary.started === manifest.started &&
      summary.mode === manifest.mode &&
      summary.clean === true &&
      summary.verdict === "PASS" &&
      !summary.error &&
      !summary.reason &&
      !bytes("errors.jsonl").length,
  );
  requireStudy(typeof summary.runId === "string" && summary.runId.length > 0);
  const checkpoints = lines("checkpoints.jsonl");
  const records = lines("observations.jsonl");
  const ids = Array.from({ length: study.count }, (_, i) => `sample${i}`);
  // Reconcile exactly the bytes we render. The writer's evidence() helper can
  // create a missing directory, so supply only the two read operations here.
  reconcile(
    {
      read: (name) => (name === "checkpoints.jsonl" ? checkpoints : records),
      verify(i, digest) {
        requireStudy(
          createHash("sha256")
            .update(bytes(`sample-${i}.png`))
            .digest("hex") === digest,
        );
      },
    },
    summary.runId,
    ids,
  );
  requireStudy(
    isDeepStrictEqual(
      checkpoints.at(-1).checkpoint.state,
      checkpoints.at(-2).checkpoint.state,
    ),
  );
  const manifestHash = hash(manifest);
  for (const [i, { checkpoint: cp }] of checkpoints.entries()) {
    requireStudy(
      cp.state.input.manifestHash === manifestHash &&
        cp.graphFingerprint === checkpoints[0].checkpoint.graphFingerprint,
    );
    requireStudy(isDeepStrictEqual(cp.completedNodeIds, ids.slice(0, i + 1)));
  }
  return summarizeStudy(manifest, summary, records, checkpoints.length);
}

type Manifest = {
  revision: string;
  identity: Observation["identity"] & { loader: string; target: string };
  baseline: Reading[];
};
function measurements(rows: Observation[], manifest: Manifest) {
  const identity = manifest.identity;
  for (const key of ["document", "loader", "target", "version"] as const)
    requireStudy(typeof identity[key] === "string" && identity[key]);
  requireStudy(/^Chrome\/[0-9.]+$/.test(identity.version));
  const baseline: Reading[] = manifest.baseline;
  requireStudy(
    isDeepStrictEqual(
      baseline.map((r) => r.command),
      ["ready", ...prepare],
    ),
  );
  requireStudy(
    baseline.every(
      (r) => r.id === identity.document && matchesView(r.view, r.command),
    ),
  );
  const origin = timestamp(rows[0]!.scheduled);
  const rendererChanges: number[] = [];
  let previous: number[] | undefined;
  const points = rows.map((row, i) => {
    nonnegative(row.elapsed);
    nonnegative(row.elapsedMs);
    const slot = timing(study, i, row.elapsed);
    requireStudy(
      slot.status === row.status &&
        slot.delayMs === row.delayMs &&
        slot.dueMs === row.dueMs &&
        slot.delayMs >= 0,
    );
    const started = timestamp(row.started);
    const ended = timestamp(row.ended);
    requireStudy(
      timestamp(row.scheduled) === origin + slot.dueMs &&
        started >= timestamp(row.scheduled) &&
        ended >= started,
    );
    // UTC stamps have millisecond resolution; durations use the monotonic clock.
    requireStudy(
      Math.abs(started - origin - row.elapsed) <= 1 &&
        Math.abs(ended - started - row.elapsedMs) <= 1,
    );
    requireStudy(
      row.verdict === "PASS" && isDeepStrictEqual(row.identity, identity),
    );
    const current = validateResource(row, rows[i - 1]?.resource);
    if (previous && !isDeepStrictEqual(previous, current))
      rendererChanges.push(i);
    previous = current;
    const interactions = validateReadings(row, i, baseline.at(-1)!);
    const { pssKiB, rssKiB, heapBytes, domNodes } = row.resource;
    return {
      utc: row.started,
      delayMs: slot.delayMs,
      status: slot.status,
      functional: row.readings.length > 0,
      interactions,
      cpu: row.cpu,
      pssKiB,
      rssKiB,
      heapBytes,
      domNodes,
    };
  });
  return { points, rendererChanges, origin };
}

type Summary = Awaited<
  ReturnType<typeof import("./stability-session.ts").monitor>
> & {
  started: string;
  ended: string;
  clean: boolean;
  setupMs: number;
  finalizationMs: number;
};
function summarizeStudy(
  manifest: Manifest,
  summary: Summary,
  rows: Observation[],
  checkpoints: number,
) {
  const { points, rendererChanges, origin } = measurements(rows, manifest);
  const latency = latencySummary(points.flatMap((p) => p.interactions));
  const times = validateTimes(summary.spans, summary.times.elapsedMs, rows);
  const active = points.filter((p) => p.functional).length;
  const late = points.filter((p) => p.status === "LATE").length;
  const missed = points.filter((p) => p.status === "MISSED").length;
  requireStudy(
    timestamp(summary.started) <= origin &&
      timestamp(summary.ended) >= timestamp(rows.at(-1)!.ended),
  );
  requireStudy(
    isDeepStrictEqual(times, summary.times) &&
      isDeepStrictEqual(rendererChanges, summary.rendererChanges),
  );
  requireStudy(
    latency &&
      isDeepStrictEqual(latency, summary.latency) &&
      latency.within500 >= 0.95 &&
      latency.max <= 2000,
  );
  requireStudy(
    active === summary.active &&
      rows.length === summary.measured &&
      summary.unattempted === 0 &&
      late === summary.late &&
      missed === 0 &&
      isDeepStrictEqual(summary.missed, []),
  );
  requireStudy(summary.growth === false && summary.slowdown === false);
  nonnegative(summary.setupMs);
  nonnegative(summary.finalizationMs);
  return {
    revision: manifest.revision,
    verdict: summary.verdict,
    clean: summary.clean,
    version: manifest.identity.version,
    rendererChanges,
    checkpoints,
    active,
    late,
    missed,
    planned: study.count,
    assessments: study.active.length,
    points,
    times,
    latency,
    origin,
    setupMs: summary.setupMs,
    finalizationMs: summary.finalizationMs,
  };
}
export type NightShift = ReturnType<typeof load>;

export function readNightShift(home = userInfo().homedir): NightShift | null {
  try {
    const base = privateDir(join(home, ".rem-qa"));
    return load(privateDir(join(base, "stability-2GExtT")));
  } catch {
    // Missing or inconsistent evidence must not invalidate independent receipts.
    return null;
  }
}
