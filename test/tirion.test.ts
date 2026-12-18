import { expect, test } from "vitest";
import { inspect, readExecutable } from "../src/tirion.ts";
import {
  mkdtempSync,
  writeFileSync,
  symlinkSync,
  chmodSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

test("binary provisioning only reads canonical trusted executable files, never launches them", () => {
  const root = mkdtempSync(join(tmpdir(), "rem-binary-"));
  try {
    const file = join(root, "tirion");
    const fixture = Buffer.from("\x7fELFsample");
    writeFileSync(file, fixture, { mode: 0o700 });
    expect(readExecutable(file)).toEqual(fixture);
    symlinkSync(file, join(root, "link"));
    symlinkSync(root, join(root, "alias"));
    for (const path of [
      "tirion",
      root,
      root + "/alias/tirion",
      root + "/link",
      root + "/../tirion",
      file + "\0",
    ])
      expect(() => readExecutable(path)).toThrow();
    for (const mode of [0o600, 0o777]) {
      chmodSync(file, mode);
      expect(() => readExecutable(file)).toThrow("Unsafe file");
    }
    chmodSync(file, 0o700);
    writeFileSync(file, "#!/bin/sh");
    expect(() => readExecutable(file)).toThrow("not a launcher");
  } finally {
    rmSync(root, { recursive: true });
  }
});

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

test("storage rejects a substituted home or a noncanonical workspace even on success", () => {
  const tirion_home = "/tmp/tirion-home";
  const leaf = `work-${"a".repeat(32)}`;
  const workspace_root = `${tirion_home}/workspaces/${leaf}`;
  for (const override of [
    { tirion_home: "/tmp/other" },
    { tirion_home: `${tirion_home}/` },
    { workspace_root: `${tirion_home}-other/workspaces/${leaf}` },
    { workspace_root: `${tirion_home}/../tirion-home/workspaces/${leaf}` },
    { workspace_root: `${workspace_root}/child` },
    { workspace_root: workspace_root.slice(0, -1) },
    { workspace_root: [workspace_root] },
  ]) {
    const data = { artifacts: [], tirion_home, workspace_root, ...override };
    expect(inspect("paths", 0, JSON.stringify({ data }))).toBe("FAIL");
  }
});
