import type { Finding } from "./morning-evidence.ts";
import { roles } from "./trial-recovery.ts";

// Shared by presentation tests and supervised QA. These times belong to the
// example report, never to the execution log of a test.
export const at = (n: number) =>
  new Date(Date.UTC(2026, 1, 2, 3, 4, n)).toISOString();
export function syntheticTrial(start = at(0)): Finding {
  const stamp = (seconds: number) =>
    new Date(Date.parse(start) + seconds * 1000).toISOString();
  return {
    kind: "Trial",
    title: "Synthetic finding",
    decision: "PREVENTIVE_REGRESSION",
    reason: "Only the historical parent failed.",
    id: "a".repeat(64),
    file: `dream-${"a".repeat(64)}.json`,
    hash: "b".repeat(64),
    parent: "c".repeat(40),
    fix: "d".repeat(40),
    snapshot: "e".repeat(40),
    stages: roles.map((role, i) => ({
      role,
      started: stamp(2 * i),
      ended: stamp(2 * i + 1),
      checkpoint: `stage-${i}`,
    })),
    checkpoints: 7,
    recoveries: [],
    started: stamp(0),
    ended: stamp(12),
    candidate: "Verified on historical parent only",
    flags: ["--memory=512m", "--cpus=1"],
    checks: [
      {
        name: "parent-malformed",
        exit: 1,
        verdict: "FAIL",
        attempt: 1,
        ms: 125,
      },
      { name: "fix-malformed", exit: 4, verdict: "PASS", attempt: 2, ms: 80 },
      { name: "candidate-clean", exit: 0, verdict: "PASS", attempt: 3, ms: 34 },
    ],
  };
}
