import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export type ProcessInfo = { id: number; type: string; cpuTime: number };
export type Memory = { rssKiB: number | null; pssKiB: number | null };

function field(pid: number, file: string, key: string) {
  try {
    const line = readFileSync(`/proc/${pid}/${file}`, "utf8")
      .split("\n")
      .find((value) => value.startsWith(key));
    const value = Number(line?.trim().split(/\s+/)[1]);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

// Only inspect PIDs reported by this dedicated browser's private pipe. Kernel
// restrictions can make PSS unavailable, especially for sandboxed renderers.
export function memory(pid: number): Memory {
  return {
    rssKiB: field(pid, "status", "VmRSS:"),
    pssKiB: field(pid, "smaps_rollup", "Pss:"),
  };
}

export function profileBytes(path: string): number | null {
  try {
    let bytes = 0;
    for (const entry of readdirSync(path)) {
      const file = join(path, entry);
      const stat = lstatSync(file);
      if (stat.isDirectory()) {
        const size = profileBytes(file);
        if (size === null) return null;
        bytes += size;
      } else if (stat.isFile()) bytes += stat.size;
    }
    return bytes;
  } catch {
    return null;
  }
}

export function resources(processes: ProcessInfo[], read = memory) {
  if (
    !processes.some((p) => p.type === "browser") ||
    !processes.some((p) => p.type === "renderer")
  )
    throw new Error("Browser or renderer process missing");
  const members = processes.map((p) => ({ ...p, ...read(p.id) }));
  function total(key: keyof Memory) {
    return members.every((p) => p[key] !== null)
      ? members.reduce((n, p) => n + p[key]!, 0)
      : null;
  }
  return { members, pssKiB: total("pssKiB"), rssKiB: total("rssKiB") };
}
export type Sample = ReturnType<typeof resources> & {
  atMs: number;
  profileBytes: number | null;
  heapBytes: number | null;
  domNodes: number | null;
};

// A changed process set has no comparable CPU baseline, not a 0% reading.
export function cpuPercent(previous: Sample | undefined, current: Sample) {
  if (
    !previous ||
    previous.members.length !== current.members.length ||
    previous.atMs >= current.atMs
  )
    return null;
  let seconds = 0;
  for (const member of current.members) {
    const prior = previous.members.find(
      (p) => p.id === member.id && p.type === member.type,
    );
    if (!prior || member.cpuTime < prior.cpuTime) return null;
    seconds += member.cpuTime - prior.cpuTime;
  }
  return (100000 * seconds) / (current.atMs - previous.atMs);
}
