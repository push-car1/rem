import { test, expect } from "vitest";
import {
  existsSync,
  linkSync,
  mkdtempSync,
  statSync,
  symlinkSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { withPrivateTemp } from "../src/paths.ts";
import { fence, readApproved } from "../src/isolation.ts";

test("rejects links, traversal, control files and unauthorized outputs", () => {
  const root = mkdtempSync(join(tmpdir(), "rem-input-"));
  try {
    writeFileSync(join(root, "a.js"), "safe");
    symlinkSync("a.js", join(root, "b.js"));
    for (const name of [
      "b.js",
      "../a.js",
      "AGENTS.md",
      "tirion-settings.toml",
      ".git/config",
    ])
      expect(() => readApproved(root, name, [name])).toThrow();
    expect(() => readApproved(root, "a.js", ["other.js"])).toThrow();
    expect(readApproved(root, "a.js", ["a.js"]).toString()).toBe("safe");
  } finally {
    rmSync(root, { recursive: true });
  }
});
test("even explicitly listed inputs must be regular, bounded and beneath a real directory", () => {
  const root = mkdtempSync(join(tmpdir(), "rem-input-"));
  try {
    const path = join(root, "input.js");
    writeFileSync(path, Buffer.alloc(1_000_001));
    expect(() => readApproved(root, "input.js", ["input.js"])).toThrow(
      "Unsafe file",
    );
    writeFileSync(path, "content");
    symlinkSync(root, join(root, "redirect"));
    expect(() =>
      readApproved(join(root, "redirect"), "input.js", ["input.js"]),
    ).toThrow();
    linkSync(path, join(root, "second.js"));
    expect(() => readApproved(root, "input.js", ["input.js"])).toThrow(
      "Unsafe file",
    );
    for (const name of ["nested/input.js", "input.js\0", "..\\input.js", path])
      expect(() => readApproved(root, name, [name])).toThrow("Unapproved path");
  } finally {
    rmSync(root, { recursive: true });
  }
});

test("scratch directories are unique and owner-only and always cleaned on failure", () => {
  const root = mkdtempSync(join(tmpdir(), "rem-scratch-"));
  let failed = "";
  try {
    const first = withPrivateTemp(
      "canary",
      (path) => {
        expect(dirname(path)).toBe(root);
        expect(statSync(path).mode & 0o777).toBe(0o700);
        return path;
      },
      root,
    );
    expect(existsSync(first)).toBe(false);
    expect(() =>
      withPrivateTemp(
        "tirion",
        (path) => {
          failed = path;
          writeFileSync(join(path, "sample"), "test");
          throw new Error("provision failed");
        },
        root,
      ),
    ).toThrow("provision failed");
    expect(failed).not.toBe(first);
    expect(existsSync(failed)).toBe(false);
  } finally {
    rmSync(root, { recursive: true });
  }
});

test("Tirion storage uses the coding worker's disposable tmpfs, not a host mount", () => {
  const args = fence("coding");
  expect(args).toContain("--env=TIRION_HOME=/tmp/tirion-home");
  expect(args).toContain(
    "--tmpfs=/tmp:rw,nosuid,nodev,noexec,size=64m,mode=1777",
  );
  expect(args).not.toContainEqual(
    expect.stringMatching(/^(--mount|--volume|-v)/),
  );
});

test.each(["coding", "experiment"] as const)(
  "offline %s profile denies inheritance and access",
  (role) => {
    expect(fence(role)).toEqual(
      expect.arrayContaining([
        "--unsetenv-all",
        "--read-only",
        "--network=none",
        "--cap-drop=all",
        "--http-proxy=false",
        `--timeout=${role === "coding" ? 300 : 120}`,
      ]),
    );
  },
);
