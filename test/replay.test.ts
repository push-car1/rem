import { expect, test } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  fingerprint,
  sha256,
  blob,
  type HistoricalCase,
} from "../src/archivist.ts";
import { observe, classify } from "../src/experimenter.ts";
import { markdown } from "../src/receipt.ts";
import { replay } from "../src/replay.ts";
import { openState } from "../src/state.ts";
import { verifyArchive } from "../src/target.ts";

// Synthetic unit inputs only. The real replay is a separate offline Podman check.
const history: HistoricalCase = {
  discoveryId: fingerprint("parent", "fixture"),
  origin: {
    repository: "unit fixture",
    parent: "parent",
    fix: "fix",
    date: "fixture",
    subject: "synthetic",
    license: "fixture",
    affected: [],
    lockHash: "lock",
    fixture: "incorrect.md",
    fixtureHash: "fixture",
    assertionHash: "assertion",
    upstreamPatch: { source: "fixture", sha256: sha256(""), diff: "" },
  },
};
const message =
  "Cannot read or parse config file 'non-existent-file-path.yaml': ENOENT: no such file or directory, open '/work/test/non-existent-file-path.yaml'\n";
const lint = "incorrect.md:1:1 error MD001/heading-increment fixture\n";
function output(exit: number, stderr: string, stdout = "") {
  return JSON.stringify({ node: "v22.23.1", exit, stdout, stderr });
}
function samples() {
  return ["parent", "parent", "fix", "fix"].map((revision, i) => ({
    revision,
    task: `${revision}-${1 + (i % 2)}`,
    attempt: i + 1,
    started: "start",
    ended: "end",
    ...observe(
      0,
      revision === "parent" ? output(1, message + lint) : output(4, message),
    ),
  }));
}

test("stable case identity excludes run IDs and changes with input or origin", () => {
  expect(fingerprint("parent", "fixture")).toBe(history.discoveryId);
  expect(fingerprint("other", "fixture")).not.toBe(history.discoveryId);
  expect(fingerprint("parent", "changed")).not.toBe(history.discoveryId);
  expect(() => blob("HEAD", "markdownlint.js")).toThrow("Unapproved");
});
test("archive tampering and missing or extra dependencies fail closed", () => {
  const entries: [string, { resolved: string; integrity: string }][] = [
    [
      "module",
      {
        resolved: "unused",
        integrity:
          "sha512-" + createHash("sha512").update("test").digest("base64"),
      },
    ],
  ];
  const encoded = Buffer.from("test").toString("base64");
  verifyArchive(entries, [encoded]);
  for (const archive of [null, [], [encoded, encoded], ["corrupt"], [{}]])
    expect(() => verifyArchive(entries, archive)).toThrow();
});
test("a container failure, bad envelope or unrelated CLI error cannot establish a regression", () => {
  for (const status of [1, 4, 125, null])
    expect(() => observe(status, output(1, message + lint))).toThrow(
      "Container",
    );
  for (const malformed of [
    "not-json",
    "{}",
    "null",
    output(-1, message),
    output(1.5, message),
  ])
    expect(() => observe(0, malformed)).toThrow();
  for (const other of [
    output(1, lint),
    output(4, message + lint),
    output(1, message),
    output(4, message, "noise"),
    output(4, message + "untrusted"),
  ])
    expect(observe(0, other).verdict).toBe("INCONCLUSIVE");
  expect(JSON.stringify(observe(0, output(1, "secret-canary")))).not.toContain(
    "secret-canary",
  );
});
test("repeatability requires four independent, consistent observations in revision order", () => {
  const trials = samples();
  expect(classify(history, trials)).toBe("HISTORICAL_REPRODUCED");
  expect(classify(history, trials.slice(1))).toBe("INCONCLUSIVE");
  expect(classify(history, [...trials].reverse())).toBe("INCONCLUSIVE");
  expect(
    classify(
      history,
      trials.map((t) => ({ ...t, attempt: 1 })),
    ),
  ).toBe("INCONCLUSIVE");
  trials[0]!.stderrHash = "different";
  expect(classify(history, trials)).toBe("INCONCLUSIVE");
});

test("Omega retains the fingerprint across infrastructure failure, reopen and duplicate replay; corrupt evidence blocks dispatch", async () => {
  const root = mkdtempSync("/tmp/rem-day2-");
  let db = openState(root);
  try {
    let calls = 0;
    const collect = () => history;
    const fail = () => {
      calls++;
      throw new Error("worker unavailable");
    };
    await expect(replay(db, collect, fail)).rejects.toThrow("infrastructure");
    const row = db.prepare("SELECT shift,receipt FROM discoveries").get()!;
    expect(row.receipt).toBeNull();
    const first = await replay(db, collect, () => samples());
    expect(first.cached).toBe(false);
    expect(first.receipt.shift).toBe(row.shift);
    expect(first.receipt.workflow.checkpoints).toHaveLength(3);
    expect(first.receipt.newDiscovery).toBe(false);
    expect(markdown(first.receipt)).toContain("not a new discovery");
    db.close();
    db = openState(root);
    const duplicate = await replay(db, collect, fail);
    expect(duplicate.cached).toBe(true);
    expect(duplicate.receipt).toEqual(first.receipt);
    db.exec("UPDATE discoveries SET receipt='{}'");
    await expect(replay(db, collect, fail)).rejects.toThrow();
    expect(calls).toBe(1);
  } finally {
    db.close();
    rmSync(root, { recursive: true });
  }
});
