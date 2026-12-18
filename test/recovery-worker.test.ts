import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { launch } from "../src/recovery.ts";
import { openState } from "../src/state.ts";

// The real interrupt still happens in a separate process. Run the restore CLI
// in this worker so we can inspect its state at each refusal and after resume.
const script = resolve("src/recovery.ts");
const originalArgs = process.argv;
const originalCwd = process.cwd();
let root: string;
let db: ReturnType<typeof openState>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rem-worker-"));
  process.chdir(root);
});

afterEach(() => {
  process.argv = originalArgs;
  process.chdir(originalCwd);
  vi.doUnmock("../src/state.ts");
  vi.restoreAllMocks();
  if (db?.isOpen) db.close();
  rmSync(root, { recursive: true });
});

async function runCli(...args: string[]) {
  vi.resetModules();
  process.argv = [process.execPath, script, ...args];
  await import("../src/recovery.ts");
}

test.each([
  ["--proof-worker", "restore"],
  ["--proof-worker", "unknown", "night"],
  ["--proof-worker", "restore", ""],
  ["--proof-worker", "restore", "night", "another-root"],
  ["restore", "other-root", "night"],
])(
  "invalid worker invocation %# is rejected before creating state",
  async (...args) => {
    await expect(runCli(...args)).rejects.toThrow("Invalid proof mode");
    expect(readdirSync(root)).toEqual([]);
  },
);

// Retain the real connection for inspecting and closing it on a rejected run.
function trackWorkerState() {
  db = openState(root);
  vi.doMock(import("../src/state.ts"), async (original) => ({
    ...(await original()),
    openState: (path: string) => {
      expect(path).toBe(".");
      return db;
    },
  }));
}

test("an undelivered interruption cannot be reported as a resume or repeated as a fresh proof", async () => {
  // Never deliver a signal inside Vitest. The subprocess test covers real SIGKILL.
  const signal = vi.spyOn(process, "kill").mockReturnValue(false);
  trackWorkerState();
  const interrupt = () => runCli("--proof-worker", "interrupt", "no-signal");
  await expect(interrupt()).rejects.toThrow("Workflow did not resume");
  expect(signal).toHaveBeenCalledWith(process.pid, "SIGKILL");
  expect(db.prepare("SELECT status FROM attempts").get()?.status).toBe(
    "running",
  );
  await expect(interrupt()).rejects.toThrow("Proof already exists");
  expect(signal).toHaveBeenCalledTimes(1);
  expect(db.prepare("SELECT key FROM effects").all()).toHaveLength(1);
  expect(
    db.prepare("SELECT event FROM events WHERE event='resumed-from'").all(),
  ).toHaveLength(0);
});

test("restore checks the checkpoint, shift and reservation before consuming the effect", async () => {
  const shift = "worker-proof";
  expect(launch(root, shift, "interrupt").signal).toBe("SIGKILL");
  trackWorkerState();
  const restore = (id = shift) => runCli("--proof-worker", "restore", id);
  const first = db.prepare("SELECT checkpoint, hash FROM snapshots").get()!;
  db.exec("UPDATE snapshots SET hash='broken'");
  await expect(restore()).rejects.toThrow("Corrupt checkpoint");
  db.prepare("UPDATE snapshots SET hash=?").run(first.hash!);
  await expect(restore("wrong-shift")).rejects.toThrow(
    "Incompatible checkpoint",
  );
  const pending = db.prepare("SELECT deadline FROM attempts").get()!;
  db.exec("UPDATE attempts SET deadline=0");
  await expect(restore()).rejects.toThrow("Cannot reconcile");
  expect(
    db.prepare("SELECT event FROM events WHERE event='reconciled'").all(),
  ).toHaveLength(0);
  expect(db.prepare("SELECT status FROM attempts").get()?.status).toBe(
    "running",
  );
  db.prepare("UPDATE attempts SET deadline=?").run(pending.deadline!);
  await restore();
  expect(db.isOpen).toBe(false);
  db = openState(root);
  expect(db.prepare("SELECT status FROM attempts").get()?.status).toBe(
    "passed",
  );
  expect(db.prepare("SELECT key FROM effects").all()).toEqual([
    { key: `${shift}:checkpoint-proof:verify` },
  ]);
  expect(
    db.prepare("SELECT detail FROM events WHERE event='resumed-from'").get()
      ?.detail,
  ).toBe(first.checkpoint);
  expect(db.prepare("SELECT checkpoint FROM snapshots").all()).toHaveLength(3);
  await expect(restore()).rejects.toThrow("Incompatible checkpoint");
}, 20000);

test("the default CLI reports a separate private proof and linked worker runs", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  await runCli();
  const report = JSON.parse(log.mock.calls.at(-1)![0]);
  expect(report.root).toMatch(/^\.rem\/proof-[\w-]+$/);
  expect(report.signal).toBe("SIGKILL");
  expect(report.effects).toHaveLength(1);
  expect(report.checkpoints).toHaveLength(3);
  expect(report.events.at(-1).detail).toBe(report.checkpoints[0].checkpoint);
  expect(readdirSync(".rem")).toContain(report.root.slice(5));
}, 30000);
