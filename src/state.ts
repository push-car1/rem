import { DatabaseSync } from "node:sqlite";
import { closeSync, constants, lstatSync, openSync } from "node:fs";
import { directory } from "./paths.ts";
import { join } from "node:path";

const busyTimeout = 3000;

function stateFile(root: string) {
  const file = join(directory(root, true), "controller.sqlite");
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    const entry = lstatSync(file + suffix, { throwIfNoEntry: false });
    if (
      entry &&
      (!entry.isFile() ||
        entry.nlink !== 1 ||
        entry.uid !== process.getuid?.() ||
        (entry.mode & 0o022) !== 0)
    )
      throw new Error("Unsafe state file");
  }
  // Set private permissions at creation without truncating an existing ledger.
  closeSync(
    openSync(
      file,
      constants.O_CREAT |
        constants.O_RDWR |
        constants.O_NOFOLLOW |
        constants.O_NONBLOCK,
      0o600,
    ),
  );
  return file;
}

// SQLite can return a different journal mode without throwing. Verify the
// effective connection before any checkpoint or reservation may be written.
export function configureState(db: DatabaseSync) {
  db.exec(
    "PRAGMA trusted_schema=OFF; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;",
  );
  if (
    db.prepare("PRAGMA journal_mode").get()?.journal_mode !== "wal" ||
    db.prepare("PRAGMA synchronous").get()?.synchronous !== 2 ||
    db.prepare("PRAGMA foreign_keys").get()?.foreign_keys !== 1 ||
    db.prepare("PRAGMA busy_timeout").get()?.timeout !== busyTimeout ||
    db.prepare("PRAGMA trusted_schema").get()?.trusted_schema !== 0
  )
    throw new Error("Unsafe SQLite configuration");
}

export function openState(root = ".rem") {
  const db = new DatabaseSync(stateFile(root), {
    timeout: busyTimeout,
    enableForeignKeyConstraints: true,
    enableDoubleQuotedStringLiterals: false,
    allowExtension: false,
  });
  try {
    configureState(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function atomic<T>(db: DatabaseSync, action: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = action();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
