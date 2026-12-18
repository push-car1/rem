import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { snapshot } from "./archivist.ts";
import { directory, readRegular } from "./paths.ts";
import { dependencies, verifyArchive } from "./target.ts";

const privateFile = { flag: "wx", mode: 0o600 } as const;
const owned = (path: string, limit: number) =>
  readRegular(
    path,
    (s) => s.uid === process.getuid?.() && !(s.mode & 0o022) && s.size <= limit,
  );

// Proof filenames are identifiers: preserve UTF-16 code-unit order across locales.
export function compareProofNames(left: string, right: string) {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

// No SQLite connection to the production database in the controller. Even a
// normal read-only WAL connection can create sidecars. Only inspect a quiet,
// immutable database, with extensions, user startup files and bytecode off.
export function productionManifest(root: string) {
  directory(root);
  directory(root, true);
  const names = readdirSync(root);
  if (names.some((n) => n.startsWith("controller.sqlite-")))
    throw new Error("Production database is not quiescent");
  const receipts = names
    .filter((n) => n.startsWith("dream-"))
    .sort(compareProofNames);
  if (!receipts.length) throw new Error("Missing production receipts");
  return ["controller.sqlite", ...receipts].map((name) => ({
    name,
    hash: createHash("sha256")
      .update(owned(join(root, name), 64 * 1024 * 1024))
      .digest("hex"),
  }));
}

export function productionPreflight(root: string) {
  const manifest = productionManifest(root);
  const result = execFileSync("/usr/bin/python3", ["-I", "-B", "-"], {
    cwd: root,
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin" },
    timeout: 5000,
    stdio: ["pipe", "pipe", "pipe"],
    input: `import sqlite3
con = sqlite3.connect('file:controller.sqlite?mode=ro&immutable=1', uri=True)
con.execute('PRAGMA trusted_schema=OFF')
con.execute('PRAGMA query_only=ON')
if con.execute('PRAGMA integrity_check').fetchall() != [('ok',)] or con.execute('PRAGMA foreign_key_check').fetchone():
    raise SystemExit('Invalid production database')
if con.execute("SELECT 1 FROM attempts WHERE status IN ('running','uncertain') OR used IS NULL").fetchone():
    raise SystemExit('Outstanding production reservation')
if con.execute('SELECT simulated,micros FROM policy').fetchall() != [(0,0)]:
    raise SystemExit('Unexpected production authorization')
if con.execute('SELECT 1 FROM dreams WHERE receipt IS NULL').fetchone():
    raise SystemExit('Unfinished production trial')
if con.execute("SELECT 1 FROM sqlite_schema WHERE name='trial_progress'").fetchone() and con.execute('SELECT 1 FROM trial_progress').fetchone():
    raise SystemExit('Production trial in progress')
print('ok')
`,
  });
  if (result.trim() !== "ok") throw new Error("Production preflight failed");
  return manifest;
}

// Build a bare repository from object bytes only. Never copy configuration,
// remotes, hooks, credentials, alternates, controller state or receipts.
function copyObjects(source: string, dest: string, part = "") {
  directory(source);
  mkdirSync(dest, { mode: 0o700 });
  for (const name of readdirSync(source)) {
    const from = join(source, name);
    const to = join(dest, name);
    if (!part && /^(?:pack|info|[0-9a-f]{2})$/.test(name)) {
      copyObjects(from, to, name);
      continue;
    }
    const allowed =
      part === "pack"
        ? /^pack-[a-f0-9]{40}\.(?:idx|pack|rev)$/.test(name)
        : /^[0-9a-f]{2}$/.test(part) && /^[0-9a-f]{38}$/.test(name);
    if (!allowed) throw new Error("Unsupported or shared Git object storage");
    writeFileSync(to, owned(from, 64 * 1024 * 1024), privateFile);
  }
}

export function prepareProofRoot(production: string) {
  const root = mkdtempSync(join(directory(production, true), "podman-proof-"));
  const state = directory(join(root, ".rem"), true);
  const source = directory(join(production, "markdownlint.git"));
  const git = directory(join(state, "markdownlint.git"), true);
  mkdirSync(join(git, "refs"), { mode: 0o700 });
  writeFileSync(join(git, "HEAD"), snapshot + "\n", privateFile);
  copyObjects(join(source, "objects"), join(git, "objects"));
  const shallow = join(source, "shallow");
  if (lstatSync(shallow, { throwIfNoEntry: false })) {
    const data = owned(shallow, 65536).toString("ascii");
    if (!/^(?:[a-f0-9]{40}\n)+$/.test(data))
      throw new Error("Invalid shallow boundary");
    writeFileSync(join(git, "shallow"), data, privateFile);
  }
  for (const name of ["baseline.json", "snapshot.json"]) {
    writeFileSync(
      join(state, name),
      owned(join(production, name), 24 * 1024 * 1024),
      privateFile,
    );
  }
  return root;
}

// Run only inside the proof working directory, before starting the clock.
export function verifyInputs() {
  for (const current of [false, true]) {
    const path = current ? ".rem/snapshot.json" : ".rem/baseline.json";
    verifyArchive(
      dependencies(current),
      JSON.parse(owned(path, 24 * 1024 * 1024).toString("utf8")),
    );
  }
}
