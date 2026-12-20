import { lstatSync, mkdtempSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { directory } from "./paths.ts";

// Use the OS account's home, not HOME, TMPDIR or a caller-supplied path.
export function createQaDirectory(purpose: "run" | "layout" | "stability") {
  const home = directory(userInfo().homedir);
  const stat = lstatSync(home);
  if (stat.uid !== process.getuid?.() || (stat.mode & 0o022) !== 0)
    throw new Error("QA requires an owner-controlled home directory");
  const base = directory(join(home, ".rem-qa"), true);
  const prefix = { run: "run-", layout: "layout-", stability: "stability-" }[
    purpose
  ];
  return directory(mkdtempSync(join(base, prefix)), true);
}
