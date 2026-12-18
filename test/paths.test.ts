import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { directory, readRegular } from "../src/paths.ts";

// Control only the race between inspection and use; operate on real files.
vi.mock(import("node:fs"), async (original) => {
  const fs = await original();
  return {
    ...fs,
    mkdirSync: vi.fn(fs.mkdirSync),
    realpathSync: vi.fn(fs.realpathSync),
  };
});

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rem-paths-"));
});
afterEach(() => {
  vi.resetAllMocks();
  rmSync(root, { recursive: true });
});

test("a concurrent private mkdir is accepted only after checking the resulting directory", async () => {
  const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
  const child = join(root, "worker");
  vi.mocked(mkdirSync).mockImplementationOnce(() => {
    fs.mkdirSync(child, { mode: 0o700 });
    fs.mkdirSync(child); // The caller loses the race with EEXIST.
  });
  expect(directory(child, true)).toBe(child);
  expect(statSync(child).mode & 0o777).toBe(0o700);
});

test("mkdir errors other than EEXIST propagate to the controller", () => {
  const denied = Object.assign(new Error("creation denied"), {
    code: "EACCES",
  });
  vi.mocked(mkdirSync).mockImplementationOnce(() => {
    throw denied;
  });
  expect(() => directory(join(root, "worker"), true)).toThrow(denied);
});

test("a changed canonical path is rejected after walking its components", () => {
  vi.mocked(realpathSync).mockReturnValueOnce(join(root, "elsewhere"));
  expect(() => directory(root, true)).toThrow("Unsafe directory alias");
});

test("same-sized replacement between validation and open fails the inode check", () => {
  const file = join(root, "input.js");
  writeFileSync(file, "safe");
  expect(() =>
    readRegular(file, () => {
      renameSync(file, join(root, "original"));
      writeFileSync(file, "swap");
      return true;
    }),
  ).toThrow("Unsafe file");
});

test("a shortened file after descriptor validation cannot yield partial evidence", () => {
  const file = join(root, "input.js");
  writeFileSync(file, "complete");
  let checks = 0;
  expect(() =>
    readRegular(file, () => {
      if (++checks === 2) truncateSync(file, 1);
      return true;
    }),
  ).toThrow("File changed while reading");
});
