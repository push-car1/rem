import { expect, test } from "vitest";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { openState } from "../src/state.ts";

test("a second controller process sees committed state; unsafe roots are rejected", () => {
  const root = mkdtempSync(join(tmpdir(), "rem-"));
  try {
    const db = openState(root);
    db.exec("CREATE TABLE proof(id INTEGER); INSERT INTO proof VALUES(42)");
    db.close();
    const output = execFileSync(
      process.execPath,
      ["--input-type=module", "-"],
      {
        cwd: root,
        input: `import {openState} from ${JSON.stringify(resolve("src/state.ts"))};\nconsole.log(openState('.').prepare('SELECT id FROM proof').get().id);`,
      },
    );
    expect(output.toString().trim()).toBe("42");
    symlinkSync(root, join(root, "link"));
    expect(() => openState(join(root, "link"))).toThrow("private");
  } finally {
    rmSync(root, { recursive: true });
  }
});
