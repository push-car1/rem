import { spawnSync } from "node:child_process";
import type { Evidence } from "./guardian.ts";
import { engineEnv, image, podman, requireRootless } from "./isolation.ts";

function query(args: string[]) {
  const result = spawnSync(podman, args, {
    env: engineEnv(),
    encoding: "utf8",
    timeout: 5000,
    maxBuffer: 256 * 1024,
    killSignal: "SIGKILL",
  });
  if (result.error || result.signal || result.status !== 0)
    throw new Error(`Podman ${args[0]} check failed`);
  return result.stdout.trim();
}

// Observe the entire quiet engine window, not just successful ledger entries.
// Never request inspect payloads, environment values, labels or container logs.
function events(since: string) {
  return query([
    "events",
    "--stream=false",
    "--since",
    since,
    "--filter",
    "type=container",
    "--format",
    "{{.Status}}|{{.ID}}|{{.TimeNano}}|{{.Image}}",
  ]);
}

function requireIdle() {
  if (query(["ps", "--all", "--quiet"]))
    throw new Error("Proof requires an idle, dedicated Podman store");
}

export function workerPreflight() {
  requireRootless();
  requireIdle();
  if (
    !["file", "journald"].includes(
      query(["info", "--format", "{{.Host.EventLogger}}"]),
    )
  )
    throw new Error("Podman events unavailable");
  query(["image", "exists", image]);
  const id = query(["image", "inspect", "--format", "{{.ID}}", image]);
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error("Unverified local image");
  const since = new Date().toISOString();
  if (events(since)) throw new Error("Unexpected Podman activity");
  return { since, id };
}

export function matchWorkers(
  output: string,
  imageId: string,
  evidence: Evidence[],
) {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const line of output.split("\n")) {
    const [status, id, nano, source] = line.split("|");
    if (!id || !/^[0-9a-f]{64}$/.test(id) || !nano || !/^\d{19}$/.test(nano))
      throw new Error("Unusable Podman event");
    seen.add(id);
    if (!status || ["exec", "restart", "restore", "kill"].includes(status))
      throw new Error("Unexpected Podman execution");
    if (status !== "start") continue;
    const t = evidence[ids.length];
    const at = Number(BigInt(nano) / 1000000n);
    if (
      !t ||
      ids.includes(id) ||
      ![image, imageId, `sha256:${imageId}`].includes(source!) ||
      !(Date.parse(t.started) <= at && at <= Date.parse(t.ended))
    )
      throw new Error("Unmatched Podman start");
    ids.push(id);
  }
  if (!ids.length || ids.length !== seen.size || ids.length !== evidence.length)
    throw new Error("Incomplete Podman accounting");
  return ids;
}

export function auditWorkers(
  window: ReturnType<typeof workerPreflight>,
  evidence: Evidence[],
  prior: string[] = [],
) {
  requireIdle();
  const ids = matchWorkers(events(window.since), window.id, evidence);
  if (prior.some((id, i) => ids[i] !== id))
    throw new Error("Podman event history changed");
  return ids;
}
