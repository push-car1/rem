import { expect, test } from "vitest";
import { inspect } from "../src/tirion.ts";

test("only the expected interactive refusal with zero model steps counts as a transport check", () => {
  const refusal = {
    schema_version: 1,
    exit_code: 1,
    exit_classification: "failure",
    outcome: { status: "failed" },
    model_steps: 0,
    error:
      'cannot run "/status" with --prompt: it needs an interactive session',
  };
  expect(inspect("status", 1, JSON.stringify(refusal))).toBe(
    "EXPECTED_REJECTION",
  );
  for (const input of [
    "bad",
    "{}",
    JSON.stringify({ ...refusal, model_steps: 1 }),
    JSON.stringify({ ...refusal, exit_classification: "permission_fail" }),
    JSON.stringify({ success: true }),
  ])
    expect(inspect("status", 1, input)).toBe("FAIL");
});
test("storage must stay in the disposable worker, and errors never pass", () => {
  const data = {
    artifacts: [],
    workspace_root: `/tmp/tirion-home/workspaces/work-${"a".repeat(32)}`,
    tirion_home: "/tmp/tirion-home",
  };
  expect(inspect("paths", 0, JSON.stringify({ data }))).toBe("PASS");
  expect(inspect("paths", 1, JSON.stringify({ data }))).toBe("FAIL");
  expect(
    inspect(
      "paths",
      0,
      JSON.stringify({ data: { ...data, workspace_root: "/" } }),
    ),
  ).toBe("FAIL");
});
