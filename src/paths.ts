import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  type Stats,
} from "node:fs";
import { join, parse, resolve, sep } from "node:path";

// Check each component before creating children. Recursive mkdir alone would
// follow an ancestor symlink and could create state outside the requested tree.
export function directory(root: string, createPrivate = false) {
  if (!root.trim() || root.includes("\0") || root.split(sep).includes(".."))
    throw new Error("Unsafe directory path");
  const absolute = resolve(root);
  let current = parse(absolute).root;
  for (const segment of absolute.slice(current.length).split(sep)) {
    current = join(current, segment);
    if (createPrivate && !lstatSync(current, { throwIfNoEntry: false })) {
      try {
        mkdirSync(current, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
    if (!lstatSync(current).isDirectory())
      throw new Error("Expected a private directory without links");
  }
  if (realpathSync(absolute) !== absolute)
    throw new Error("Unsafe directory alias");
  if (createPrivate) {
    const stat = lstatSync(absolute);
    if (stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0)
      throw new Error("State requires a private, owner-only directory");
  }
  return absolute;
}

// Host scratch space stays under REM's private root, not the public temp tree.
// Each synchronous job receives only its own freshly created directory.
export function withPrivateTemp<T>(
  purpose: "canary" | "tirion",
  job: (path: string) => T,
  root = ".rem",
): T {
  const prefix = purpose === "canary" ? "canary-" : "tirion-";
  const path = mkdtempSync(join(directory(root, true), prefix));
  try {
    return job(directory(path, true));
  } finally {
    rmSync(path, { recursive: true });
  }
}

// Inspect and read the same descriptor. Reject links, devices and pipes before
// opening; O_NOFOLLOW and the identity check also guard against a swapped leaf.
export function readRegular(file: string, validate: (stat: Stats) => boolean) {
  const entry = lstatSync(file);
  if (!entry.isFile() || entry.nlink !== 1 || !validate(entry))
    throw new Error("Unsafe file");
  const fd = openSync(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(fd);
    if (
      stat.dev !== entry.dev ||
      stat.ino !== entry.ino ||
      stat.nlink !== 1 ||
      !validate(stat)
    )
      throw new Error("Unsafe file");
    const bytes = readFileSync(fd);
    if (bytes.length !== stat.size)
      throw new Error("File changed while reading");
    return bytes;
  } finally {
    closeSync(fd);
  }
}
