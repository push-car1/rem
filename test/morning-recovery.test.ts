import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blob, sha256 } from "../src/archivist.ts";
import { openState } from "../src/state.ts";
import { Ledger } from "../src/limits.ts";
import {
  assess,
  guardEdit,
  revisions,
  seal,
  type Check,
  type Evidence,
} from "../src/guardian.ts";
import { historicalProposal } from "../src/healer.ts";
import { proofInputs, boundary } from "../src/proof-evidence.ts";
import { roles, graph, contract } from "../src/trial-recovery.ts";
import {
  makeTrialReceipt,
  exportTrial,
  trialVersion,
} from "../src/trial-receipt.ts";
import { readMorning } from "../src/morning-evidence.ts";
import { summarize } from "../src/morning.ts";
import { workerResult } from "./trial-fixture.ts";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, readdirSync: vi.fn(fs.readdirSync) };
});
vi.mock("../src/archivist.ts", async (original) => {
  const { archiveFixture } = await import("./trial-fixture.ts");
  return archiveFixture(await original<typeof import("../src/archivist.ts")>());
});
vi.mock("../src/target.ts", () => ({ harnessHash: "synthetic" }));
const cwd = process.cwd();
let root: string;
const folder = ".rem/podman-proof-abcdef";
const at = (second: number) =>
  new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rem-morning-proof-"));
  process.chdir(root);
});
afterEach(() => {
  process.chdir(cwd);
  rmSync(root, { recursive: true });
});

// Build persisted rows, not a workflow: all inputs, times and outputs are fixtures.
function storedTrial(recovery = false, proofFolder = folder) {
  if (recovery) {
    mkdirSync(proofFolder, { mode: 0o700 });
    process.chdir(proofFolder);
  }
  const db = openState();
  try {
    new Ledger(db);
    db.exec(`CREATE TABLE dreams(fingerprint,shift,started,receipt,hash);
      CREATE TABLE observations(shift,task,payload,hash);
      CREATE TABLE dream_steps(id,shift,run,payload,hash);
      CREATE TABLE trial_progress(id);`);
    const { history, variation, sources } = proofInputs();
    const shift = recovery ? `synthetic-${proofFolder}` : "synthetic-primary",
      started = at(0);
    const evidence: Evidence[] = [];
    const patch = () =>
      guardEdit(
        sources.parent,
        sha256(sources.parent),
        historicalProposal(evidence),
      );
    for (const stage of ["parent", "fix", "snapshot", "candidate"] as const) {
      const revision = revisions[stage];
      const names: Check[] = ["malformed", "malformed", "regression"];
      if (stage === "candidate") names.push("missing", "lint", "clean");
      const candidate = stage === "candidate" ? patch().source : undefined;
      for (const [n, check] of names.entries()) {
        const task = `${stage}-${check}-${n === 1 ? 2 : 1}`;
        const attempt = evidence.length + 1;
        const result = workerResult(revision, true, Infinity, check, candidate);
        const item = {
          ...assess(check, result.status, result.stdout),
          stage,
          check,
          attempt,
          revision,
          sourceHash: sha256(candidate ?? blob(revision, "markdownlint.js")),
          seal: seal(variation),
          started: at(attempt * 2 + (candidate ? 6 : 3)),
          ended: at(attempt * 2 + (candidate ? 7 : 4)),
        };
        evidence.push(item);
        const payload = JSON.stringify(item);
        db.prepare("INSERT INTO observations VALUES(?,?,?,?)").run(
          shift,
          task,
          payload,
          sha256(payload),
        );
        const begin = Date.parse(item.started);
        db.prepare(
          "INSERT INTO attempts VALUES(?,?,?,'experiment',?,1,0,0,0,'passed',?,?)",
        ).run(
          attempt,
          shift,
          task,
          variation.fingerprint,
          begin,
          begin + 120000,
        );
      }
    }
    const steps = roles.map((nodeId, i) => ({
      nodeId,
      superstep: i,
      status: "succeeded",
      startedAt: at([0, 2, 4, 23, 25, 39][i]!),
      endedAt: at([1, 3, 22, 24, 38, 40][i]!),
    }));
    const checkpoints = Array.from({ length: 7 }, (_, i) => `cp-${i}`);
    for (const [i, id] of checkpoints.entries()) {
      const nodes = roles.slice(0, i + 1);
      const payload = JSON.stringify({
        id,
        graphFingerprint: "fixture",
        superstep: nodes.length - 1,
        completedNodeIds: nodes,
        scheduledNodeIds: nodes,
        nextNodeIds: roles.slice(i + 1, i + 2),
        matchedEdgeIds: graph.edges.slice(0, i + 1).map((e) => e.id),
        phase: i === 6 ? "finished" : "after_superstep",
        createdAt: steps[i]?.endedAt ?? at(41),
        state: {
          input: { shift, started, contract, version: trialVersion },
          steps: steps.slice(0, i + 1),
        },
      });
      db.prepare("INSERT INTO dream_steps VALUES(?,?,?,?,?)").run(
        id,
        shift,
        recovery && i < 4 ? "first" : "final",
        payload,
        sha256(payload),
      );
    }
    const receipt = {
      ...makeTrialReceipt(history, variation, evidence, patch().patch, {
        shift,
        started,
        run: "final",
        checkpoints,
      }),
      ended: at(42),
    };
    const payload = JSON.stringify(receipt),
      receiptHash = sha256(payload);
    db.prepare("INSERT INTO dreams VALUES(?,?,?,?,?)").run(
      variation.fingerprint,
      shift,
      started,
      payload,
      receiptHash,
    );
    exportTrial(receipt);
    if (!recovery) return;
    const workers = evidence.map((t) => sha256(String(t.attempt)));
    const before = {
      shift,
      started,
      run: "first",
      steps: db
        .prepare("SELECT * FROM dream_steps ORDER BY rowid LIMIT 4")
        .all(),
      attempts: db.prepare("SELECT * FROM attempts ORDER BY id LIMIT 11").all(),
      observations: db
        .prepare("SELECT * FROM observations ORDER BY rowid LIMIT 11")
        .all(),
      evidence: evidence.slice(0, boundary),
      receiptHash: null,
    };
    const report = {
      shift,
      started,
      receiptHash,
      decision: receipt.decision,
      receipt: `${proofFolder}/.rem/dream-${variation.fingerprint}.json`,
      checkpoints: 7,
      inference: "BLOCKED",
      publication: "BLOCKED",
      targetGate: "NOT_VERIFIED",
      runs: ["first", "final"],
      interruptedAfter: 11,
      additional: 4,
      outstanding: 0,
      experiments: 15,
    };
    writeFileSync(
      "interrupted.json",
      JSON.stringify({ before, workers: workers.slice(0, boundary) }),
      { mode: 0o600 },
    );
    writeFileSync("verified.json", JSON.stringify({ report, workers }), {
      mode: 0o600,
    });
  } finally {
    db.close();
    process.chdir(root);
  }
}

test("six stage timestamps and recovery counts are sourced from verified records, never duplicate experiments", () => {
  storedTrial();
  storedTrial(true);
  const result = readMorning();
  expect(result.warnings).toEqual([]);
  const d = summarize(result);
  expect(d.findings.map((f) => f.kind)).toEqual(["Trial", "Recovery proof"]);
  expect(d.metrics.map((m) => m[1])).toEqual(["1", "12 / 15", "42.000 s", "7"]);
  expect(d.panels.map((p) => p.step?.role)).toEqual(roles);
  expect(d.events.join(" ")).toMatch(
    /Guardian.*Interrupted after 11.*4 additional/,
  );
  const path = folder + "/interrupted.json";
  const interrupted = JSON.parse(readFileSync(path, "utf8"));
  interrupted.before.attempts[0].id = 999;
  writeFileSync(path, JSON.stringify(interrupted));
  const invalid = readMorning();
  expect(invalid.warnings.join(" ")).toContain("verification failed");
  expect(summarize(invalid).events).toEqual([]);
  expect(invalid.findings).toHaveLength(1);
});

test("proofs follow code-unit order regardless of directory enumeration", () => {
  storedTrial();
  const names = [
    "podman-proof-abcdef",
    "podman-proof-Z00000",
    "podman-proof-900000",
  ];
  for (const name of names) storedTrial(true, join(".rem", name));
  for (const order of [names, [names[1]!, names[2]!, names[0]!]]) {
    vi.mocked(readdirSync).mockReturnValueOnce([...order]);
    const result = readMorning();
    expect(result.warnings).toEqual([]);
    expect(result.findings.map((f) => f.file?.split("/")[0])).toEqual([
      expect.stringMatching(/^dream-/),
      "podman-proof-900000",
      "podman-proof-Z00000",
      "podman-proof-abcdef",
    ]);
  }
});

test("an impossible but rehashed timestamp cannot supply a duration", () => {
  storedTrial();
  const db = openState();
  const cp = JSON.parse(
    String(
      db.prepare("SELECT payload FROM dream_steps WHERE id='cp-0'").get()!
        .payload,
    ),
  );
  cp.state.steps[0].startedAt = at(59);
  const payload = JSON.stringify(cp);
  db.prepare("UPDATE dream_steps SET payload=?,hash=? WHERE id='cp-0'").run(
    payload,
    sha256(payload),
  );
  db.close();
  const data = readMorning();
  expect(data.findings).toHaveLength(0);
  expect(data.warnings[0]).toContain("verification failed");
});
