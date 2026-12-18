import { test, expect } from "vitest";
import { gate } from "../src/gate.ts";

test("synthetic gate evidence must match the exact project, analysis and commit", () => {
  const expected = {
    project: "fixture",
    sha: "a".repeat(40),
    analysis: "analysis-1",
  };
  const ok = { ...expected, status: "OK" };
  expect(gate(expected, ok)).toBe("PASS");
  expect(gate(expected, { ...ok, status: "ERROR" })).toBe("FAIL");
  expect(gate(expected)).toBe("NOT_VERIFIED");
  for (const change of [
    { sha: "b".repeat(40) },
    { analysis: "previous" },
    { project: "other" },
    { status: "NONE" },
  ])
    expect(gate(expected, { ...ok, ...change })).toBe("NOT_VERIFIED");
});
