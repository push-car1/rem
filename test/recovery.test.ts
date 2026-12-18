import { test, expect } from "vitest";
import { mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { proof, launch } from "../src/recovery.ts";
import { openState } from "../src/state.ts";

test.each(["interrupt", "restore"])(
  "%s rejects a caller-selected database root without filesystem effects",
  (mode) => {
    const cwd = mkdtempSync(join(tmpdir(), "rem-cli-"));
    try {
      const root =
        mode === "interrupt" ? join(cwd, "other") : "file:other?mode=rwc";
      const child = spawnSync(
        process.execPath,
        [resolve("src/recovery.ts"), mode, root, "night"],
        {
          cwd,
          env: { PATH: "/usr/bin:/bin", HOME: cwd },
          encoding: "utf8",
          timeout: 15000,
        },
      );
      expect(child.status).toBe(1);
      expect(child.stderr).toContain("Invalid proof mode");
      expect(readdirSync(cwd)).toEqual([]);
    } finally {
      rmSync(cwd, { recursive: true });
    }
  },
  20000,
);

test("the parent checks the proof root before changing the worker directory", () => {
  const root = mkdtempSync(join(tmpdir(), "rem-parent-"));
  try {
    const alias = join(root, "alias");
    symlinkSync(root, alias);
    expect(() => launch(alias, "night", "restore")).toThrow("without links");
    expect(() => launch(root + "/child/..", "night", "restore")).toThrow(
      "Unsafe directory path",
    );
    expect(readdirSync(root)).toEqual(["alias"]);
  } finally {
    rmSync(root, { recursive: true });
  }
});

test("SIGKILL, durable resume, no duplicate effect or second resume", () => {
  const root = mkdtempSync("/tmp/rem-recovery-");
  try {
    const report = proof(root);
    expect(report.events.map((e) => e.event)).toEqual([
      "started",
      "after_superstep",
      "started",
      "interrupt",
      "reconciled",
      "started",
      "after_superstep",
      "finished",
      "resumed-from",
    ]);
    expect(report.events.at(-1)?.detail).toBe(
      report.checkpoints[0]?.checkpoint,
    );
    expect(launch(root, report.shift, "restore").stderr).toContain(
      "Incompatible checkpoint",
    );
  } finally {
    rmSync(root, { recursive: true });
  }
}, 30000);

test("corruption, incompatible workflow and missing effect all fail closed", () => {
  const root = mkdtempSync("/tmp/rem-corrupt-");
  try {
    expect(launch(root, "night", "interrupt").signal).toBe("SIGKILL");
    const db = openState(root);
    const row = db.prepare("SELECT * FROM snapshots").get()!;
    db.exec("UPDATE snapshots SET payload='broken'");
    expect(launch(root, "night", "restore").stderr).toContain(
      "Corrupt checkpoint",
    );
    const other = JSON.stringify({
      ...JSON.parse(String(row.payload)),
      version: "other",
    });
    const update = db.prepare("UPDATE snapshots SET payload=?,hash=?");
    update.run(other, createHash("sha256").update(other).digest("hex"));
    expect(launch(root, "night", "restore").stderr).toContain(
      "Incompatible checkpoint",
    );
    update.run(row.payload!, row.hash!);
    db.exec("DELETE FROM effects");
    expect(launch(root, "night", "restore").stderr).toContain(
      "Cannot reconcile",
    );
    expect(db.prepare("SELECT * FROM snapshots").all()).toHaveLength(1);
    db.close();
  } finally {
    rmSync(root, { recursive: true });
  }
}, 30000);
