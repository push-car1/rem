import { test, expect } from "vitest";
import { mkdtempSync, symlinkSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fence, readApproved } from "../src/isolation.ts";

test("rejects links, traversal, control files and unauthorized outputs", () => {
  const root = mkdtempSync("/tmp/rem-input-");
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
