import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runChecks } from "../src/morning-qa.ts";
import { checks } from "../src/morning-qa-cases.ts";
import { sha256 } from "../src/archivist.ts";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rem-qa-test-"));
});
afterEach(() => rmSync(root, { recursive: true }));
const read = (file: string) => readFileSync(join(root, file), "utf8");
const rows = (file: string) =>
  read(file)
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));

test("QA requires explicit supervised mode and cannot accept output paths or run in CI", () => {
  for (const args of [
    [],
    ["--supervised-calibration"],
    ["--supervised-calibration", root],
  ]) {
    const child = spawnSync(
      process.execPath,
      [resolve("src/morning-qa.ts"), ...args],
      {
        cwd: root,
        encoding: "utf8",
        env: { PATH: "/usr/bin:/bin", HOME: root },
        timeout: 15000,
      },
    );
    expect(child.status, child.stderr).toBe(1);
    expect(child.stderr).toContain("interactive terminal");
    expect(child.stdout).toBe("");
  }
  expect(readdirSync(root)).toEqual([]);
}, 50000);

// Only tiny injected unit cases exercise Omega. Never invoke the calibration suite.
test("Omega links real checkpoints to fresh observations including failures and unavailable measurements", async () => {
  const observed = vi.fn(() => "observed");
  const fixture = { label: "unit only" };
  const passed = await runChecks(
    root,
    [
      { id: "match", expected: "observed", observe: observed },
      { id: "mismatch", expected: "expected", observe: () => "different" },
      {
        id: "unavailable",
        expected: "measurement",
        observe: () => {
          throw new Error("no measurement");
        },
      },
    ],
    fixture,
    "unit",
  );
  expect(passed).toBe(false);
  expect(observed).toHaveBeenCalledOnce();
  expect(readdirSync(root).sort()).toEqual([
    "checkpoints.jsonl",
    "manifest.json",
    "results.jsonl",
    "summary.md",
  ]);
  for (const name of readdirSync(root))
    expect(statSync(join(root, name)).mode & 0o777).toBe(0o600);
  const manifest = JSON.parse(read("manifest.json"));
  expect(manifest.fixtureHash).toBe(sha256(JSON.stringify(fixture)));
  const checkpoints = rows("checkpoints.jsonl");
  expect(checkpoints.map((r) => r.checkpoint.phase)).toEqual([
    "after_superstep",
    "after_superstep",
    "after_superstep",
    "finished",
  ]);
  const results = rows("results.jsonl");
  expect(results.map((r) => r.status)).toEqual([
    "PASS",
    "FAIL",
    "INCONCLUSIVE",
  ]);
  expect(results.map((r) => r.observed)).toEqual([
    "observed",
    "different",
    "no measurement",
  ]);
  for (const [
    i,
    { workflowRunId, checkpoint, ...result },
  ] of results.entries()) {
    const cp = checkpoints[i]!;
    expect(workflowRunId).toBe(cp.workflowRunId);
    expect(checkpoint).toBe(cp.checkpoint.id);
    expect(cp.checkpoint.state.nodes[result.id].content.digest).toBe(
      sha256(JSON.stringify(result)),
    );
    expect(Date.parse(result.started)).toBeGreaterThanOrEqual(
      Date.parse(manifest.started),
    );
    expect(Date.parse(result.ended)).toBeGreaterThanOrEqual(
      Date.parse(result.started),
    );
    expect(result.elapsedMs).toBeGreaterThanOrEqual(0);
    expect(read("summary.md")).toContain(checkpoint);
  }
  expect(read("summary.md")).toContain("1 passed · 1 failed · 1 inconclusive");
});

test("the runner rejects a shared output directory before writing evidence", async () => {
  chmodSync(root, 0o750);
  const check = { id: "single", expected: "ok", observe: vi.fn(() => "ok") };
  await expect(runChecks(root, [check], {}, "unit")).rejects.toThrow(
    "owner-only",
  );
  expect(check.observe).not.toHaveBeenCalled();
  expect(readdirSync(root)).toEqual([]);
});

test("a completed unit check cannot be replayed into the same directory", async () => {
  const check = { id: "single", expected: "ok", observe: vi.fn(() => "ok") };
  await expect(runChecks(root, [check, check], {}, "unit")).rejects.toThrow(
    "duplicate",
  );
  expect(await runChecks(root, [check], {}, "unit")).toBe(true);
  await expect(runChecks(root, [check], {}, "unit")).rejects.toThrow("EEXIST");
  expect(check.observe).toHaveBeenCalledOnce();
});

test("the seven supervised QA checks stay distinct and in checkpoint order", () => {
  expect(checks.map((c) => c.id)).toEqual([
    "formatting",
    "yearEnd",
    "leapDay",
    "proofOrder",
    "filtering",
    "keyboard",
    "responsive",
  ]);
});

test("synthetic controls exercise the console's actual filter and key handlers without browser services", () => {
  const observe = (id: string) => checks.find((c) => c.id === id)!.observe();
  expect(observe("filtering")).toBe(
    "parent-malformed / No matching checks / 3 checks shown",
  );
  expect(observe("keyboard")).toBe("Narrator:5 / Archivist:0");
});
