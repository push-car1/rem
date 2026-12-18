import { mock } from "node:test";
import { basename } from "node:path";
import * as archive from "../src/archivist.ts";
import { openState } from "../src/state.ts";
import { archiveFixture, workerResult } from "./trial-fixture.ts";

if (
  process.cwd() !== process.env.HOME ||
  !basename(process.cwd()).startsWith("rem-trial-")
)
  throw new Error("Disposable trial test directory required");
const db = openState();
const stop = process.argv[2];
mock.module(new URL("../src/archivist.ts", import.meta.url), {
  namedExports: archiveFixture(archive),
});
mock.module(new URL("../src/target.ts", import.meta.url), {
  namedExports: {
    harnessHash: "fixture-harness",
    prepareTarget: () => ({ run: workerResult }),
  },
});

// Interrupt only this child, immediately after a real SQLite commit. No
// interruption flags, alternate workers or user-selected roots in REM itself.
const exec = db.exec.bind(db);
mock.method(db, "exec", (sql: string) => {
  exec(sql);
  if (sql !== "COMMIT") return;
  const { steps, passed, running, observations } = db
    .prepare(
      `SELECT
    (SELECT count(*) FROM dream_steps) AS steps,
    (SELECT count(*) FROM observations) AS observations,
    (SELECT count(*) FROM attempts WHERE status='passed') AS passed,
    (SELECT count(*) FROM attempts WHERE status='running') AS running`,
    )
    .get()!;
  if (
    stop === `step-${steps}` ||
    stop === `effect-${passed}` ||
    (stop === "running" && running) ||
    (stop === "unacknowledged" && running && observations === 1)
  )
    process.kill(process.pid, "SIGKILL");
});
if (stop === "proof") {
  const { armBoundary } = await import("../src/proof-evidence.ts");
  armBoundary(db, () => {
    process.kill(process.pid, "SIGKILL");
    throw new Error("Expected proof interruption");
  });
}
const { trial } = await import("../src/trial.ts");
await trial(db);
throw new Error("Expected interruption");
