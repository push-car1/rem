#!/usr/bin/env node
import { accessSync, constants } from "node:fs";
import { join } from "node:path";
import { openState } from "./state.ts";

function installed(name: string) {
  return process.env.PATH?.split(":").some((dir) => {
    try {
      accessSync(join(dir, name), constants.X_OK);
      return true;
    } catch {
      return false;
    }
  })
    ? "installed"
    : "missing";
}

async function doctor() {
  const omega = await Promise.all([
    import("@future-agi/omega-core/workflow"),
    import("@future-agi/omega-core/subagents"),
  ]).then(
    ([w, s]) =>
      w.AgentWorkflowRunner && s.SubagentSupervisor ? "functional" : "missing",
    () => "missing",
  );
  const db = openState();
  try {
    console.log(
      JSON.stringify(
        {
          node: process.version,
          omegaExports: omega,
          sqlite:
            db.prepare("PRAGMA quick_check").get()?.quick_check === "ok"
              ? "functional"
              : "blocked",
          git: installed("git"),
          podman: installed("podman"),
          tirion: installed("tirion"),
          inference: "blocked",
          authorizedUsd: 0,
          publication: "blocked",
          sonarCloud: "blocked",
        },
        null,
        2,
      ),
    );
  } finally {
    db.close();
  }
}

async function reproduce() {
  const { replay } = await import("./replay.ts");
  const { exportReceipt } = await import("./receipt.ts");
  const db = openState();
  try {
    const { receipt, cached } = await replay(db);
    const path = exportReceipt(receipt);
    console.log(
      JSON.stringify(
        {
          cached,
          decision: receipt.decision,
          path,
          shift: receipt.shift,
          workflow: receipt.workflow,
          trials: receipt.reproduction.trials.map(
            ({ task, exit, missingConfig, lintErrors, verdict }) => ({
              task,
              exit,
              missingConfig,
              lintErrors,
              verdict,
            }),
          ),
        },
        null,
        2,
      ),
    );
    if (receipt.decision !== "HISTORICAL_REPRODUCED") process.exitCode = 1;
  } finally {
    db.close();
  }
}

async function runTrial() {
  const { trial } = await import("./trial.ts");
  const { exportTrial } = await import("./trial-receipt.ts");
  const db = openState();
  try {
    const { cached, receipt } = await trial(db);
    const path = exportTrial(receipt);
    const { shift, started, ended, decision, workflow } = receipt;
    console.log(
      JSON.stringify({
        cached,
        path,
        shift,
        started,
        ended,
        decision,
        run: workflow.run,
        checkpoints: workflow.checkpoints.length,
        inference: receipt.repair.inference,
        gate: receipt.quality.gate,
      }),
    );
    console.table(
      receipt.reproduction.evidence.map(({ stage, check, exit, verdict }) => ({
        stage,
        check,
        exit,
        verdict,
      })),
    );
    if (decision === "INCONCLUSIVE" || decision === "REPAIR_UNVERIFIED")
      process.exitCode = 1;
  } finally {
    db.close();
  }
}

if (process.argv[2] === "doctor") await doctor();
else if (process.argv[2] === "trial" && process.argv.length === 3)
  await runTrial();
else if (process.argv[2] === "replay" && process.argv.length === 3)
  await reproduce();
else if (process.argv[2] === "morning" && process.argv.length === 3) {
  const { exportMorning } = await import("./morning.ts");
  console.log(await exportMorning());
} else {
  console.error("Usage: rem doctor | replay | trial | morning");
  process.exitCode = 2;
}
