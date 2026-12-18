import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync, writeSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { engineEnv } from "./isolation.ts";
import { directory, readRegular } from "./paths.ts";
import {
  armBoundary,
  boundary,
  inspectProof,
  proofInputs,
} from "./proof-evidence.ts";
import {
  compareProofNames,
  prepareProofRoot,
  productionManifest,
  productionPreflight,
  verifyInputs,
} from "./proof-state.ts";
import { auditWorkers, workerPreflight } from "./proof-workers.ts";
import { openState } from "./state.ts";
import { trial } from "./trial.ts";

const script = fileURLToPath(import.meta.url);
const checkout = dirname(dirname(script));
const production = join(checkout, ".rem");
const marker = "candidate-malformed-2 committed\n";

function requireProofDirectory() {
  const root = process.cwd();
  if (
    dirname(root) !== production ||
    !/^podman-proof-[a-zA-Z0-9]{6}$/.test(basename(root))
  )
    throw new Error("Not a disposable Podman proof directory");
  directory(root, true);
  directory(".rem", true);
}

// This module is only launched by the supervisor for the interruption leg.
// The second process uses the normal trial CLI, without this instrumentation.
async function interruptChild() {
  requireProofDirectory();
  const ticket = readRegular(
    "armed",
    (s) =>
      s.uid === process.getuid?.() &&
      s.size < 100 &&
      (s.mode & 0o777) === 0o600,
  );
  if (
    process.stdin.isTTY ||
    !ticket.toString().startsWith(`${process.ppid}:`) ||
    !ticket.equals(readFileSync(0))
  )
    throw new Error("Supervisor handoff required");
  if (
    readdirSync(".rem").sort(compareProofNames).join() !==
    "baseline.json,markdownlint.git,snapshot.json"
  )
    throw new Error("Expected fresh proof state");
  const db = openState();
  try {
    armBoundary(db, () => {
      writeSync(1, marker);
      process.kill(process.pid, "SIGKILL");
      throw new Error("Interruption not delivered");
    });
    await trial(db);
    throw new Error("Missed proof boundary");
  } finally {
    db.close();
  }
}

function launch(deadline: number, interrupt: boolean) {
  requireProofDirectory();
  const timeout = deadline - Date.now();
  if (timeout <= 0 || !Number.isSafeInteger(timeout))
    throw new Error("Original deadline expired");
  const args = interrupt
    ? [script, "--interrupt"]
    : [join(dirname(script), "cli.ts"), "trial"];
  const ticket = interrupt ? `${process.pid}:${randomUUID()}` : "";
  if (interrupt) writeFileSync("armed", ticket, { flag: "wx", mode: 0o600 });
  const child = spawnSync(process.execPath, args, {
    input: ticket,
    cwd: process.cwd(),
    env: engineEnv(),
    encoding: "utf8",
    timeout,
    killSignal: "SIGKILL",
    maxBuffer: 65536,
  });
  if (child.error)
    throw new Error(
      "Controller launch or timeout failure; inspect proof state",
    );
  if (interrupt) {
    if (child.signal !== "SIGKILL" || child.stdout !== marker)
      throw new Error("Controlled interruption not confirmed");
  } else {
    if (child.signal || child.status !== 0 || Date.now() > deadline)
      throw new Error("Restoration failed or expired");
    const summary = JSON.parse(child.stdout.split("\n")[0]!);
    if (
      summary.cached !== false ||
      summary.decision !== "PREVENTIVE_REGRESSION"
    )
      throw new Error("Unexpected restored result");
  }
}

function supervise() {
  if (
    process.cwd() !== checkout ||
    process.platform !== "linux" ||
    !process.versions.node.startsWith("22.") ||
    Number(process.versions.node.split(".")[1]) < 18 ||
    !process.getuid?.() ||
    process.execArgv.length
  )
    throw new Error(
      "Use the trusted checkout root and a non-root Linux account without Node flags",
    );
  const manifest = productionPreflight(production);
  function unchanged() {
    if (
      JSON.stringify(productionManifest(production)) !==
      JSON.stringify(manifest)
    )
      throw new Error("Production state changed");
  }
  try {
    const root = prepareProofRoot(production);
    console.error(`Private recovery evidence: .rem/${basename(root)}`);
    process.chdir(root);
    requireProofDirectory();
    verifyInputs();
    const inputs = proofInputs();
    const window = workerPreflight();
    unchanged();
    const start = Date.now();
    launch(start + 180000, true);
    const before = inspectProof(inputs);
    const deadline = Date.parse(before.started) + 180000;
    if (
      Date.parse(before.started) < start ||
      Date.parse(before.started) > Date.now()
    )
      throw new Error("Invalid original start");
    const prefix = auditWorkers(window, before.evidence);
    const options = { flag: "wx", mode: 0o600 } as const;
    writeFileSync(
      "interrupted.json",
      JSON.stringify({ before, workers: prefix }),
      options,
    );
    unchanged();
    launch(deadline, false);
    const after = inspectProof(inputs, before);
    const workers = auditWorkers(window, after.evidence, prefix);
    const report = {
      shift: after.shift,
      started: after.started,
      runs: [before.run, after.run],
      checkpoints: after.steps.length,
      interruptedAfter: boundary,
      additional: workers.length - prefix.length,
      experiments: workers.length,
      outstanding: 0,
      decision: "PREVENTIVE_REGRESSION",
      inference: "BLOCKED",
      publication: "BLOCKED",
      receiptHash: after.receiptHash,
      targetGate: "NOT_VERIFIED",
      receipt: `.rem/${basename(root)}/.rem/dream-${inputs.variation.fingerprint}.json`,
    };
    unchanged();
    writeFileSync(
      "verified.json",
      JSON.stringify({ report, workers }),
      options,
    );
    return report;
  } finally {
    process.chdir(checkout);
    unchanged();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === script) {
  try {
    if (process.argv.length !== 3)
      throw new Error("Expected a single proof mode");
    if (process.argv[2] === "--supervised") {
      const report = supervise();
      console.log(JSON.stringify({ ...report, productionUnchanged: true }));
    } else if (process.argv[2] === "--interrupt") await interruptChild();
    else throw new Error("Explicit --supervised opt-in required");
  } catch (error) {
    // No subprocess output, provider configuration or target logs in diagnostics.
    const reason =
      error instanceof Error && !error.message.includes("\n")
        ? error.message
        : "Preflight or verification failed";
    console.error(
      `Recovery proof stopped: ${reason}. Preserve state; do not retry.`,
    );
    process.exitCode = 1;
  }
}
