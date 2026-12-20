import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createQaDirectory } from "../src/morning-qa-storage.ts";
import { measureLayout } from "../src/morning-qa-layout.ts";

// Real private directories, but never the operator's home or a real browser.
const fake = vi.hoisted(() => ({ home: "", spawn: vi.fn() }));
vi.mock("node:os", async (original) => ({
  ...(await original<typeof import("node:os")>()),
  userInfo: () => ({ homedir: fake.home }),
}));
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawnSync: fake.spawn,
}));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    existsSync: (path: string) =>
      path === "/usr/bin/chromium" || fs.existsSync(path),
  };
});

let base: string;
beforeEach(() => {
  fake.home = mkdtempSync(join(tmpdir(), "rem-qa-home-"));
  base = join(fake.home, ".rem-qa");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fake.spawn.mockReset();
  rmSync(fake.home, { recursive: true });
});

function ownerOnly(path: string, mode = 0o700) {
  const stat = statSync(path);
  expect(stat.uid).toBe(process.getuid!());
  expect(stat.mode & 0o777).toBe(mode);
}

test("QA creates distinct owner-only runs under the account home regardless of HOME and TMPDIR", () => {
  vi.stubEnv("HOME", join(fake.home, "other"));
  vi.stubEnv("TMPDIR", join(fake.home, "shared"));
  const first = createQaDirectory("run");
  const second = createQaDirectory("run");
  expect(first).not.toBe(second);
  ownerOnly(base);
  for (const run of [first, second]) {
    expect(dirname(run)).toBe(base);
    ownerOnly(run);
  }
});

test("a stability run gets a separate private evidence directory", () => {
  const study = createQaDirectory("stability");
  expect(dirname(study)).toBe(base);
  expect(study).toContain("/stability-");
  ownerOnly(study);
  expect(readdirSync(study)).toEqual([]);
});

test("QA rejects a shared or differently owned home before creating anything", () => {
  chmodSync(fake.home, 0o770);
  expect(() => createQaDirectory("run")).toThrow("owner-controlled");
  chmodSync(fake.home, 0o700);
  vi.spyOn(process, "getuid").mockReturnValue(statSync(fake.home).uid + 1);
  expect(() => createQaDirectory("layout")).toThrow("owner-controlled");
  expect(readdirSync(fake.home)).toEqual([]);
});

test("a shared or linked QA base is rejected rather than reused or repaired", () => {
  mkdirSync(base);
  chmodSync(base, 0o755);
  expect(() => createQaDirectory("layout")).toThrow("owner-only");
  expect(readdirSync(base)).toEqual([]);
  const other = join(fake.home, "other");
  mkdirSync(other, { mode: 0o700 });
  rmSync(base, { recursive: true });
  symlinkSync(other, base);
  expect(() => createQaDirectory("run")).toThrow("without links");
  expect(readdirSync(other)).toEqual([]);
});

test.each([0, 1])(
  "layout keeps the page and profile private and removes scratch after exit %i",
  (status) => {
    const run = createQaDirectory("run");
    let scratch = "";
    fake.spawn.mockImplementationOnce((_file, args, { cwd, env }) => {
      scratch = cwd;
      expect(dirname(cwd)).toBe(base);
      expect(cwd).not.toBe(run);
      expect(env).toMatchObject({ HOME: cwd, TMPDIR: cwd });
      ownerOnly(cwd);
      ownerOnly(join(cwd, "index.html"), 0o600);
      ownerOnly(join(cwd, "profile"));
      expect(args).toContain(`--user-data-dir=${join(cwd, "profile")}`);
      return { status, stdout: "<body>fixture</body>" };
    });
    if (status === 0) expect(measureLayout("<p>fixture</p>")).toBe("fixture");
    else
      expect(() => measureLayout("<p>fixture</p>")).toThrow(
        "measurement unavailable",
      );
    expect(fake.spawn).toHaveBeenCalledOnce();
    expect(existsSync(scratch)).toBe(false);
    ownerOnly(run);
  },
);
