import type { DatabaseSync } from "node:sqlite";
import { scenario, sha256, type HistoricalCase } from "./archivist.ts";
import { Ledger } from "./limits.ts";
import { prepareTarget } from "./target.ts";

// Podman's exit status is not the CLI exit status. Discard arbitrary diagnostic text.
export function observe(status: number | null, output: string) {
  if (status !== 0) throw new Error("Container or harness failed");
  let data;
  try {
    data = JSON.parse(output);
  } catch {
    throw new Error("Malformed experiment output");
  }
  if (
    !Number.isInteger(data?.exit) ||
    data.exit < 0 ||
    data.exit > 255 ||
    data.node !== "v22.23.1" ||
    typeof data.stdout !== "string" ||
    typeof data.stderr !== "string"
  )
    throw new Error("Invalid experiment output");
  const stderr: string = data.stderr;
  const lines = stderr.trimEnd().split("\n");
  const missingConfig =
    /^Cannot read or parse config file 'non-existent-file-path\.yaml': ENOENT: no such file or directory, open '(?:\/work\/test\/)?non-existent-file-path\.yaml'$/.test(
      lines[0]!,
    );
  const lintErrors = lines.filter((line) =>
    /^incorrect\.md:\d+(:\d+)? error MD\d{3}\b/.test(line),
  ).length;
  const stdoutEmpty = data.stdout === "";
  const expected =
    missingConfig && stdoutEmpty && lines.length === lintErrors + 1;
  const verdict =
    expected &&
    data.exit === scenario.expected.exit &&
    lintErrors === 0 &&
    !stderr.includes("error")
      ? "PASS"
      : expected && data.exit === 1 && lintErrors > 0
        ? "FAIL"
        : "INCONCLUSIVE";
  return {
    node: String(data.node),
    exit: Number(data.exit),
    stdoutEmpty,
    missingConfig,
    lintErrors,
    stdoutHash: sha256(data.stdout),
    stderrHash: sha256(stderr),
    verdict,
  } as const;
}
export type Trial = ReturnType<typeof observe> & {
  revision: string;
  task: string;
  started: string;
  ended: string;
  attempt: number;
};
export function classify(history: HistoricalCase, trials: Trial[]) {
  const { parent, fix } = history.origin;
  const expected = [parent, parent, fix, fix];
  const verified =
    trials.length === 4 &&
    new Set(trials.map((t) => t.attempt)).size === 4 &&
    trials.every(
      (t, i) =>
        t.revision === expected[i] &&
        t.verdict === (i < 2 ? "FAIL" : "PASS") &&
        t.stderrHash === trials[i - (i % 2)]!.stderrHash,
    );
  return verified ? "HISTORICAL_REPRODUCED" : "INCONCLUSIVE";
}

export function experiment(
  db: DatabaseSync,
  shift: string,
  history: HistoricalCase,
) {
  const target = prepareTarget();
  const ledger = new Ledger(db);
  const trials: Trial[] = [];
  db.exec(
    "CREATE TABLE IF NOT EXISTS trials(shift TEXT, task TEXT, payload TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY(shift,task)) STRICT",
  );
  for (const stage of ["parent", "fix"] as const) {
    const revision = history.origin[stage];
    for (const repeat of [1, 2]) {
      const task = `${stage}-${repeat}`;
      const stored = db
        .prepare("SELECT * FROM trials WHERE shift=? AND task=?")
        .get(shift, task);
      if (stored) {
        if (
          typeof stored.payload !== "string" ||
          sha256(stored.payload) !== stored.hash
        )
          throw new Error("Damaged evidence");
        const trial: Trial = JSON.parse(stored.payload);
        if (
          trial.task !== task ||
          trial.revision !== revision ||
          !db
            .prepare(
              "SELECT 1 FROM attempts WHERE id=? AND shift=? AND task=? AND status='passed'",
            )
            .get(trial.attempt, shift, task)
        )
          throw new Error("Unreconciled evidence");
        trials.push(trial);
        continue;
      }
      const { id, deadline } = ledger.reserve({
        shift,
        task,
        kind: "experiment",
        defect: history.discoveryId,
      });
      const started = new Date().toISOString();
      let uncertain = false;
      try {
        const run = target.run(revision, true, deadline);
        uncertain = !!(run.signal || run.error);
        if (uncertain) throw new Error("Uncertain worker termination");
        const result = observe(run.status, run.stdout);
        const trial = {
          ...result,
          revision,
          task,
          started,
          ended: new Date().toISOString(),
          attempt: Number(id),
        };
        const payload = JSON.stringify(trial);
        db.prepare("INSERT INTO trials VALUES(?,?,?,?)").run(
          shift,
          task,
          payload,
          sha256(payload),
        );
        trials.push(trial);
      } catch (error) {
        ledger.finish(id, uncertain ? "uncertain" : "failed");
        throw error;
      }
      // The experiment succeeded even when the historical assertion failed.
      ledger.finish(id, "passed");
    }
  }
  return trials;
}
