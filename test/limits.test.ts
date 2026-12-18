import { test, expect } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { Ledger } from "../src/limits.ts";
import { openState } from "../src/state.ts";

const task = {
  shift: "night",
  task: "a",
  kind: "coding",
  requests: 1,
  maxMicros: 10,
} as const;
test("real ledger blocks inference and publication before dispatch", () => {
  const db = new DatabaseSync(":memory:");
  const ledger = new Ledger(db);
  for (const kind of ["coding", "repair", "draft"] as const)
    expect(() => ledger.reserve({ ...task, kind })).toThrow("Disabled");
  expect(db.prepare("SELECT * FROM attempts").all()).toHaveLength(0);
  expect(() => new Ledger(db, { micros: 10 })).toThrow("Policy");
  db.close();
});
test("simulation: restart preserves reservations, spending, and uncertain usage", () => {
  const root = mkdtempSync(join(tmpdir(), "rem-"));
  let db = openState(root);
  try {
    const { id } = new Ledger(db, { micros: 15 }).reserve(task);
    db.close();
    db = openState(root);
    const next = new Ledger(db, { micros: 15 });
    expect(() => next.reserve({ ...task, maxMicros: 5 })).toThrow("Reconcile");
    next.finish(id, "failed", 8);
    db.close();
    db = openState(root);
    const last = new Ledger(db, { micros: 15 });
    expect(() => last.reserve(task)).toThrow("Budget");
    expect(() => last.reserve({ ...task, maxMicros: NaN })).toThrow("bound");
    last.finish(last.reserve({ ...task, maxMicros: 5 }).id, "timeout");
    expect(() => last.reserve({ ...task, maxMicros: 1 })).toThrow("Reconcile");
  } finally {
    db.close();
    rmSync(root, { recursive: true });
  }
});
test("simulation: retries, request caps, repair attempts and draft slots cannot reset", () => {
  const db = new DatabaseSync(":memory:");
  const ledger = new Ledger(db, { micros: 100 });
  for (let i = 0; i < 3; i++) {
    ledger.finish(ledger.reserve(task).id, "failed", 1);
    ledger.finish(
      ledger.reserve({ ...task, kind: "draft", task: `pr-${i}` }).id,
      "passed",
    );
  }
  expect(() => new Ledger(db, { micros: 100 }).reserve(task)).toThrow("Retry");
  expect(() =>
    ledger.reserve({ ...task, kind: "draft", task: "another" }),
  ).toThrow("Draft");
  ledger.finish(
    ledger.reserve({ ...task, task: "b", requests: 12 }).id,
    "failed",
    1,
  );
  expect(() => ledger.reserve({ ...task, task: "b" })).toThrow("Request");
  const repair = {
    ...task,
    kind: "repair",
    defect: "same",
    task: "fix",
  } as const;
  for (let i = 0; i < 2; i++)
    ledger.finish(ledger.reserve(repair).id, "failed", 1);
  expect(() => ledger.reserve({ ...repair, task: "other" })).toThrow("Repair");
  db.close();
});
test("a bounded diagnostic process is killed and its timeout recorded", () => {
  const db = new DatabaseSync(":memory:");
  const ledger = new Ledger(db, { micros: 0, caps: { codingMs: 100 } });
  const { id, deadline } = ledger.reserve({
    shift: "proof",
    task: "timer",
    kind: "diagnostic",
  });
  const child = spawnSync(
    process.execPath,
    ["-e", "setInterval(()=>{},1000)"],
    {
      env: {},
      timeout: Math.max(1, deadline - Date.now()),
      killSignal: "SIGKILL",
    },
  );
  expect(child.signal).toBe("SIGKILL");
  ledger.finish(id, "timeout");
  expect(db.prepare("SELECT status FROM attempts").get()?.status).toBe(
    "timeout",
  );
  expect(() =>
    ledger.reserve({ shift: "proof", task: "timer", kind: "diagnostic" }),
  ).toThrow("deadline");
  db.close();
});
