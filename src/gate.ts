// Only for evidence retrieved by a trusted controller, never a worker's verdict.
export function gate(
  expected: { project: string; sha: string; analysis: string },
  observed?: { project: string; sha: string; analysis: string; status: string },
) {
  if (
    !observed ||
    !expected.project.trim() ||
    !expected.analysis.trim() ||
    !/^[a-f0-9]{40}$/.test(expected.sha) ||
    observed.project !== expected.project ||
    observed.sha !== expected.sha ||
    observed.analysis !== expected.analysis
  )
    return "NOT_VERIFIED";
  if (observed.status === "OK") return "PASS";
  return observed.status === "ERROR" ? "FAIL" : "NOT_VERIFIED";
}
