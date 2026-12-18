import { afterEach, beforeEach, expect, test } from "vitest";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openState } from "../src/state.ts";
import { Ledger } from "../src/limits.ts";
import {
  compareProofNames,
  prepareProofRoot,
  productionManifest,
  productionPreflight,
} from "../src/proof-state.ts";

let root: string;
const object = `markdownlint.git/objects/pack/pack-${"1".repeat(40)}.pack`;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rem-proof-state-"));
  mkdirSync(join(root, "markdownlint.git/objects/pack"), { recursive: true });
  mkdirSync(join(root, "markdownlint.git/objects/info"));
  writeFileSync(join(root, object), "object");
  writeFileSync(join(root, "markdownlint.git/shallow"), "2".repeat(40) + "\n");
  writeFileSync(join(root, "markdownlint.git/config"), "not copied");
  for (const file of ["snapshot.json", "baseline.json", "dream-fixture.json"])
    writeFileSync(join(root, file), "[]");
  const db = openState(root);
  new Ledger(db);
  db.exec("CREATE TABLE dreams(receipt TEXT)");
  db.close();
});
afterEach(() => rmSync(root, { recursive: true }));

test("production check is immutable; only independent offline objects and archives cross into a fresh state", () => {
  const original = productionManifest(root);
  expect(productionPreflight(root)).toEqual(original);
  const work = prepareProofRoot(root);
  const state = join(work, ".rem");
  expect(statSync(work).mode & 0o777).toBe(0o700);
  expect(statSync(state).mode & 0o777).toBe(0o700);
  expect(readdirSync(state).sort(compareProofNames)).toEqual([
    "baseline.json",
    "markdownlint.git",
    "snapshot.json",
  ]);
  expect(readdirSync(join(state, "markdownlint.git"))).not.toContain("config");
  for (const file of [object, "baseline.json", "snapshot.json"]) {
    expect(readFileSync(join(root, file))).toEqual(
      readFileSync(join(state, file)),
    );
    expect(statSync(join(root, file)).ino).not.toBe(
      statSync(join(state, file)).ino,
    );
  }
  expect(productionManifest(root)).toEqual(original);
  writeFileSync(join(root, "dream-fixture.json"), "{} ");
  expect(productionManifest(root)).not.toEqual(original);
});

test("proof manifests keep the database first and receipt names in code-unit order", () => {
  for (const name of ["dream-a.md", "dream-Z.md", "dream-10.md", "dream-2.md"])
    writeFileSync(join(root, name), name);
  expect(productionManifest(root).map(({ name }) => name)).toEqual([
    "controller.sqlite",
    "dream-10.md",
    "dream-2.md",
    "dream-Z.md",
    "dream-a.md",
    "dream-fixture.json",
  ]);
  expect(compareProofNames("dream-a.md", "dream-a.md")).toBe(0);
});

test.each(["symlink", "hardlink", "alternate"])(
  "rejects %s input sharing",
  (kind) => {
    if (kind === "alternate")
      writeFileSync(
        join(root, "markdownlint.git/objects/info/alternates"),
        "other",
      );
    else {
      const name = join(root, "snapshot.json");
      rmSync(name);
      if (kind === "symlink") symlinkSync("baseline.json", name);
      else linkSync(join(root, "baseline.json"), name);
    }
    expect(() => prepareProofRoot(root)).toThrow(/Unsafe file|shared Git/);
  },
);

test("an active production reservation or sidecar prevents preflight without clearing it", () => {
  const db = openState(root);
  new Ledger(db).reserve({
    shift: "pending",
    task: "test",
    kind: "experiment",
  });
  db.close();
  const before = productionManifest(root);
  expect(() => productionPreflight(root)).toThrow();
  expect(productionManifest(root)).toEqual(before);
  writeFileSync(join(root, "controller.sqlite-wal"), "pending");
  expect(() => productionPreflight(root)).toThrow("not quiescent");
});
