import { expect, test } from "vitest";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { configureState, openState } from "../src/state.ts";

function privateRoot() {
  return mkdtempSync(join(tmpdir(), "rem-state-"));
}

test("new state is owner-only, uses verified durable SQLite settings and rejects extensions", () => {
  const root = privateRoot();
  try {
    const nested = join(root, "a", "b");
    const db = openState(nested);
    try {
      expect(statSync(nested).mode & 0o777).toBe(0o700);
      expect(statSync(join(nested, "controller.sqlite")).mode & 0o777).toBe(
        0o600,
      );
      expect(db.prepare("PRAGMA journal_mode").get()?.journal_mode).toBe("wal");
      expect(db.prepare("PRAGMA synchronous").get()?.synchronous).toBe(2);
      expect(db.prepare("PRAGMA busy_timeout").get()?.timeout).toBe(3000);
      expect(db.prepare("PRAGMA trusted_schema").get()?.trusted_schema).toBe(0);
      expect(() => db.enableLoadExtension(true)).toThrow();
      db.exec(
        "CREATE TABLE parent(id INTEGER PRIMARY KEY); CREATE TABLE child(id INTEGER REFERENCES parent(id))",
      );
      expect(() => db.exec("INSERT INTO child VALUES(1)")).toThrow(
        /foreign key/i,
      );
    } finally {
      db.close();
    }
  } finally {
    rmSync(root, { recursive: true });
  }
});

test("a malformed existing ledger is rejected without overwriting evidence", () => {
  const root = privateRoot();
  try {
    const file = join(root, "controller.sqlite");
    const damaged = "not a SQLite database";
    writeFileSync(file, damaged, { mode: 0o600 });
    expect(() => openState(root)).toThrow(/not a database/i);
    expect(readFileSync(file, "utf8")).toBe(damaged);
  } finally {
    rmSync(root, { recursive: true });
  }
});

test("a silently refused WAL setting fails closed", () => {
  const db = new DatabaseSync(":memory:", { timeout: 3000 });
  try {
    expect(() => configureState(db)).toThrow("Unsafe SQLite configuration");
  } finally {
    db.close();
  }
});

test("state rejects traversal, shared roots and symlink ancestors before creating children", () => {
  const root = privateRoot();
  try {
    symlinkSync(root, join(root, "alias"));
    for (const unsafe of [
      "",
      root + "/alias/child",
      root + "/dir/../child",
      root + "/bad\0path",
    ])
      expect(() => openState(unsafe)).toThrow();
    expect(existsSync(join(root, "child"))).toBe(false);
    chmodSync(root, 0o755);
    expect(() => openState(root)).toThrow("private");
    expect(existsSync(join(root, "controller.sqlite"))).toBe(false);
  } finally {
    rmSync(root, { recursive: true });
  }
});

test.each(["", "-wal", "-shm", "-journal"])(
  "rejects linked state files (%s) before SQLite touches them",
  (suffix) => {
    const root = privateRoot();
    try {
      const outside = join(root, "unrelated");
      writeFileSync(outside, "unchanged");
      const path = join(root, "controller.sqlite" + suffix);
      symlinkSync(outside, path);
      expect(() => openState(root)).toThrow("Unsafe state file");
      rmSync(path);
      linkSync(outside, path);
      expect(() => openState(root)).toThrow("Unsafe state file");
      expect(readFileSync(outside, "utf8")).toBe("unchanged");
    } finally {
      rmSync(root, { recursive: true });
    }
  },
);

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
