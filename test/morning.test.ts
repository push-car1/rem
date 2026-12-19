import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openState } from "../src/state.ts";
import { Ledger } from "../src/limits.ts";
import { archiveCase, sha256 } from "../src/archivist.ts";
import { observe } from "../src/experimenter.ts";
import { receipt, exportReceipt } from "../src/receipt.ts";
import { readMorning, type Finding } from "../src/morning-evidence.ts";
import { dashboard } from "../src/morning-html.ts";
import {
  exportMorning,
  markdown,
  summarize,
  title,
  tagline,
} from "../src/morning.ts";
import { roles } from "../src/trial-recovery.ts";

// Only synthetic records. No workflow runner, Git checkout, container or token.
vi.mock("../src/archivist.ts", async (original) => {
  const { archiveFixture } = await import("./trial-fixture.ts");
  return archiveFixture(await original<typeof import("../src/archivist.ts")>());
});
vi.mock("../src/target.ts", () => ({
  harnessHash: "fixture",
  prepareTarget: () => {
    throw new Error("Unexpected experiment");
  },
}));
const cwd = process.cwd();
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "rem-report-"));
  process.chdir(dir);
});
afterEach(() => {
  process.chdir(cwd);
  rmSync(dir, { recursive: true });
});
const at = (n: number) => new Date(Date.UTC(2026, 1, 2, 3, 4, n)).toISOString();
const mockTrial: Finding = {
  kind: "Trial",
  title: "Synthetic finding",
  decision: "PREVENTIVE_REGRESSION",
  reason: "Only the historical parent failed.",
  id: "a".repeat(64),
  file: `dream-${"a".repeat(64)}.json`,
  hash: "b".repeat(64),
  parent: "c".repeat(40),
  fix: "d".repeat(40),
  snapshot: "e".repeat(40),
  stages: roles.map((role, i) => ({
    role,
    started: at(2 * i),
    ended: at(2 * i + 1),
    checkpoint: `stage-${i}`,
  })),
  checkpoints: 7,
  recoveries: [],
  started: at(0),
  ended: at(12),
  candidate: "Verified on historical parent only",
  flags: ["--memory=512m", "--cpus=1"],
  checks: [
    { name: "parent-malformed", exit: 1, verdict: "FAIL", attempt: 1, ms: 125 },
    { name: "fix-malformed", exit: 4, verdict: "PASS", attempt: 2, ms: 80 },
    { name: "candidate-clean", exit: 0, verdict: "PASS", attempt: 3, ms: 34 },
  ],
};

test("both reports isolate recovery reruns from counts, durations and six-stage narration", () => {
  const proof: Finding = {
    ...mockTrial,
    kind: "Recovery proof",
    recoveries: ["Synthetic recovery marker"],
    ended: at(55),
  };
  const digest = summarize({ findings: [mockTrial, proof], warnings: [] });
  const html = dashboard(digest);
  for (const output of [html, markdown(digest)]) {
    for (const label of [
      title,
      tagline,
      "Needs Your Attention",
      "Synthetic recovery marker",
      "2 / 3",
      "12.000 s",
      "0.125 s",
      "Deterministic",
      "No AI-assisted",
      "--memory=512m",
      "Measured CPU and memory usage not recorded",
      mockTrial.file!,
      mockTrial.hash,
      ...roles,
    ])
      expect(output).toContain(label);
    expect(output).not.toMatch(/6 hours|six-hour|4 \/ 6/);
  }
  expect(html.match(/<figure /g)).toHaveLength(6);
  expect(html.match(/<details>/g)).toHaveLength(2);
  expect(html).toContain('datetime="' + at(4) + '"');
  expect(html).toContain("@media print");
  expect(html).toContain("@media(max-width:650px)");
  expect(html).toContain("localService === true");
  expect(html).toContain("connect-src 'none'");
  expect(html).not.toMatch(/<script[^>]*src=|<link |https?:\/\/|\bfetch\(/);
  const script = html.match(/<script>([\s\S]+)<\/script>/)![1]!;
  expect(html).toContain(
    `script-src 'sha256-${createHash("sha256").update(script).digest("base64")}'`,
  );
});

test("Dream Console only compares primary revisions and scopes filters to a receipt", () => {
  const proof: Finding = {
    ...mockTrial,
    kind: "Recovery proof",
    hash: "d".repeat(64),
    checks: [{ ...mockTrial.checks[0]!, name: "parent-proof-only" }],
    recoveries: ["Recovered fixture"],
  };
  const html = dashboard(
    summarize({ findings: [mockTrial, proof], warnings: [] }),
  );
  expect(html).toContain("REM Dream Console");
  expect(html).toContain("prefers-reduced-motion:reduce");
  expect(html.match(/aria-controls="panel-\d"/g)).toHaveLength(6);
  expect(html.match(/class="stage" aria-labelledby="agent-\d"/g)).toHaveLength(
    6,
  );
  const beforeAfter = html
    .split("Historical comparison")[1]!
    .split("</section>")[0]!;
  expect(beforeAfter).toMatch(
    /Before · Parent[\s\S]+parent-malformed[\s\S]+FAIL/,
  );
  expect(beforeAfter).toMatch(
    /After · Upstream fix[\s\S]+fix-malformed[\s\S]+PASS/,
  );
  expect(beforeAfter).not.toMatch(/proof-only|candidate-clean/);
  expect(html.match(/data-source="0"/g)).toHaveLength(3);
  expect(html.match(/data-source="1"/g)).toHaveLength(1);
  expect(html).toContain('stroke-dasharray="' + 200 / 3 + ' 100"');
  expect(html).toContain("Recovery timeline");
  expect(html.match(/Checkpoint timeline · UTC/g)).toHaveLength(2);
  const proofOnly = dashboard(summarize({ findings: [proof], warnings: [] }));
  expect(proofOnly).not.toMatch(/Historical comparison|class="ring"/);
  expect(proofOnly).toContain("No verified primary");
  expect(proofOnly).toContain("Recovered fixture");
});

test("release notes stay separate from local receipts, checks and recovery evidence", () => {
  const proof: Finding = {
    ...mockTrial,
    kind: "Recovery proof",
    recoveries: ["Interrupted after 11 acknowledged experiments."],
  };
  const digest = summarize({ findings: [mockTrial, proof], warnings: [] });
  expect(digest.findings).toEqual([mockTrial, proof]);
  expect(digest.metrics.map((m) => m[1])).toEqual([
    "1",
    "2 / 3",
    "12.000 s",
    "7",
  ]);
  expect(digest.briefing).not.toMatch(/Tirion|UTC midnight|HTTP 200/);
  for (const report of [dashboard(digest), markdown(digest)]) {
    const [local, notes] = report.split(
      "Release context · Outside trial totals",
    );
    expect(local).toContain("Deterministic Omega regression experiments");
    expect(local).toContain("Verified Podman recovery · Interrupted after 11");
    expect(local).not.toMatch(/Development case|HTTP 200/);
    expect(notes).toContain("Development case · UTC midnight rollover");
    expect(notes).toContain("Tirion-assisted functional testing");
    expect(notes).toContain("failed before the fix and passed after");
    expect(notes).toContain("Live provider connectivity · UNCERTAIN");
    expect(notes).toContain("HTTP 200");
    expect(notes).toContain("Completion and usage were not verified");
    expect(notes).toContain(
      "Autonomous overnight execution is not implemented",
    );
  }
});

test("the visible UTC timeline preserves stage order and dates across midnight", () => {
  const start = Date.parse("2026-12-31T23:59:55.125Z");
  const stamp = (seconds: number) =>
    new Date(start + seconds * 1000).toISOString();
  const trial: Finding = {
    ...mockTrial,
    started: stamp(0),
    ended: stamp(12),
    stages: mockTrial.stages.map((stage, i) => ({
      ...stage,
      started: stamp(2 * i),
      ended: stamp(2 * i + 1),
    })),
  };
  const digest = summarize({ findings: [trial], warnings: [] });
  const times = (html: string) =>
    Array.from(
      html.matchAll(/<time datetime="([^"]+)">([^<]+)<\/time>/g),
      ([, iso, label]) => [iso, label],
    );
  const text = markdown(digest);
  for (const stage of trial.stages) expect(text).toContain(stage.started);
  expect(text).toContain("12.000 s");
  expect(times(dashboard(digest))).toEqual([
    [stamp(0), "2026-12-31 23:59:55.125"],
    [stamp(2), "2026-12-31 23:59:57.125"],
    [stamp(4), "2026-12-31 23:59:59.125"],
    [stamp(6), "2027-01-01 00:00:01.125"],
    [stamp(8), "2027-01-01 00:00:03.125"],
    [stamp(10), "2027-01-01 00:00:05.125"],
  ]);
  const sameDay = summarize({ findings: [mockTrial], warnings: [] });
  expect(times(dashboard(sameDay))[0]).toEqual([at(0), "03:04:00.000"]);
});

test("inconclusive tests and rejected candidates require attention, not a new discovery", () => {
  const digest = summarize({
    findings: [
      {
        ...mockTrial,
        decision: "INCONCLUSIVE",
        reason: "Insufficient evidence.",
        candidate: "Rejected · historical candidate failed a check",
        checks: [{ ...mockTrial.checks[0]!, verdict: "INCONCLUSIVE" }],
      },
    ],
    warnings: ["Uncertain reservation"],
  });
  expect(digest.metrics[0][1]).toBe("0");
  for (const text of [markdown(digest), dashboard(digest)]) {
    expect(text).toContain("Uncertain reservation");
    expect(text).toContain("1 rejected candidate");
    expect(text).toContain("1 inconclusive");
    expect(text).not.toContain("No current defect claimed");
  }
});

test("untrusted values cannot inject markup, remote links or active report controls", () => {
  const untrusted =
    '</script><img src="https://untrusted.invalid" onerror="send()">';
  const html = dashboard(
    summarize({
      findings: [
        { ...mockTrial, title: untrusted, file: "javascript:alert(1)" },
      ],
      warnings: [untrusted],
    }),
  );
  expect(html).not.toMatch(/<img|javascript:/);
  expect(html).toContain("&lt;img");
  expect(html.match(/<script>/g)).toHaveLength(1);
});

test("no records: missing information is not shown as zero runtime or a successful trial", () => {
  const digest = summarize({ findings: [], warnings: [] });
  expect(digest.metrics.every((m) => m[1] === "—")).toBe(true);
  for (const text of [dashboard(digest), markdown(digest)]) {
    expect(text).toContain("No verified primary");
    expect(text).toContain("Execution mode unknown");
    expect(text).toContain("Release context · Outside trial totals");
    expect(text).not.toContain("Verified Podman recovery");
    expect(text).toContain("No verified trial checkpoint");
    expect(text).not.toContain("0.000 s");
  }
});

// Assemble the persisted replay schema directly. The synthetic VM timestamps
// are fixed; a report must never derive elapsed time from the reader's clock.
function fixture() {
  const db = openState();
  new Ledger(db);
  db.exec(`CREATE TABLE discoveries(fingerprint,shift,version,receipt,hash);
    CREATE TABLE trials(shift,task,payload,hash);
    CREATE TABLE replay_checkpoints(id,shift,run,payload,hash);`);
  const history = archiveCase();
  const shift = "fixture",
    run = "fixture-run";
  const rows = ["parent", "parent", "fix", "fix"].map((name, i) => {
    const fail = name === "parent";
    const task = `${name}-${(i % 2) + 1}`;
    const message =
      "Cannot read or parse config file 'non-existent-file-path.yaml': ENOENT: no such file or directory, open '/work/test/non-existent-file-path.yaml'\n";
    const observation = observe(
      0,
      JSON.stringify({
        node: "v22.23.1",
        exit: fail ? 1 : 4,
        stdout: "",
        stderr:
          message +
          (fail
            ? "incorrect.md:1:1 error MD001/heading-increment fixture\n"
            : ""),
      }),
    );
    const row = {
      ...observation,
      revision: fail ? history.origin.parent : history.origin.fix,
      task,
      attempt: i + 1,
      started: at(2 * i + 2),
      ended: at(2 * i + 3),
    };
    const payload = JSON.stringify(row);
    db.prepare("INSERT INTO trials VALUES(?,?,?,?)").run(
      shift,
      task,
      payload,
      sha256(payload),
    );
    const start = Date.parse(row.started);
    db.prepare(
      "INSERT INTO attempts VALUES(?,?,?,'experiment',?,1,0,0,0,'passed',?,?)",
    ).run(row.attempt, shift, task, history.discoveryId, start, start + 120000);
    return row;
  });
  const steps = [
    {
      nodeId: "Archivist",
      startedAt: at(0),
      endedAt: at(1),
      status: "succeeded",
    },
    {
      nodeId: "Experimenter",
      startedAt: at(2),
      endedAt: at(10),
      status: "succeeded",
    },
  ];
  const ids = ["a", "b", "c"];
  ids.forEach((id, i) => {
    const saved = steps.slice(0, i + 1);
    const payload = JSON.stringify({
      id,
      phase: i === 2 ? "finished" : "after_superstep",
      graphFingerprint: "synthetic",
      completedNodeIds: saved.map((s) => s.nodeId),
      createdAt: at(i ? 10 + i : 1),
      state: { input: {}, steps: saved },
    });
    db.prepare("INSERT INTO replay_checkpoints VALUES(?,?,?,?,?)").run(
      id,
      shift,
      run,
      payload,
      sha256(payload),
    );
  });
  const r = { ...receipt(history, rows, shift, run, ids), created: at(13) };
  const payload = JSON.stringify(r);
  db.prepare("INSERT INTO discoveries VALUES(?,?,?,?,?)").run(
    r.discoveryId,
    shift,
    r.workflow.version,
    payload,
    sha256(payload),
  );
  const path = exportReceipt(r);
  db.close();
  return path;
}

test("immutable reader verifies the ledger and JSON, generates only the report pair, and is repeatable", async () => {
  const base = fixture();
  const snapshot = () =>
    readdirSync(".rem")
      .filter((name) => !name.startsWith("morning."))
      .map((name) => [
        name,
        statSync(".rem/" + name).mtimeMs,
        readFileSync(".rem/" + name),
      ]);
  const before = snapshot();
  const evidence = readMorning();
  expect(evidence.warnings).toEqual([]);
  expect(evidence.findings).toMatchObject([
    {
      decision: "HISTORICAL_REPRODUCED",
      kind: "Replay",
      checkpoints: 3,
      started: null,
    },
  ]);
  await exportMorning();
  const output = () =>
    ["html", "md"].map((ext) => readFileSync(`.rem/morning.${ext}`, "utf8"));
  const first = output();
  for (const text of first) {
    expect(text).toContain(base.slice(5) + ".json");
    expect(text).toContain("2 / 4");
    expect(text).toContain("No verified trial checkpoint");
  }
  await exportMorning();
  expect(output()).toEqual(first);
  expect(snapshot()).toEqual(before);
});

test.each([
  "UPDATE replay_checkpoints SET hash='tampered' WHERE id='b'",
  "UPDATE trials SET payload='tampered'",
  "UPDATE attempts SET used=1 WHERE id=2",
  "UPDATE discoveries SET hash='tampered'",
  "UPDATE policy SET simulated=1",
])("damaged or simulated record is excluded: %s", (sql) => {
  fixture();
  const db = openState();
  db.exec(sql);
  db.close();
  const result = readMorning();
  expect(result.findings).toEqual([]);
  expect(result.warnings).not.toHaveLength(0);
});

test("incomplete, uncertain and missing evidence stays visible without touching outstanding reservations", () => {
  fixture();
  const db = openState();
  db.exec(
    "UPDATE discoveries SET receipt=NULL,hash=NULL; UPDATE attempts SET status='uncertain',used=NULL WHERE id=1",
  );
  db.close();
  const before = readFileSync(".rem/controller.sqlite");
  const result = readMorning();
  expect(result.findings).toHaveLength(0);
  expect(result.warnings.join(" ")).toMatch(
    /1 running or uncertain.*incomplete execution/,
  );
  expect(readFileSync(".rem/controller.sqlite")).toEqual(before);
});

test("missing export is disclosed; substituted and linked exports are never trusted", () => {
  const path = fixture() + ".json";
  rmSync(path);
  expect(readMorning().findings[0]?.file).toBeNull();
  symlinkSync("controller.sqlite", path);
  expect(readMorning().findings).toHaveLength(0);
  rmSync(path);
  writeFileSync(path, "{}", { mode: 0o600 });
  expect(readMorning().findings).toHaveLength(0);
});

test("pending WAL prevents reporting a potentially stale snapshot", () => {
  fixture();
  writeFileSync(".rem/controller.sqlite-wal", "fixture");
  const result = readMorning();
  expect(result.findings).toHaveLength(0);
  expect(result.warnings[0]).toContain("pending writes");
  expect(readFileSync(".rem/controller.sqlite-wal", "utf8")).toBe("fixture");
});
