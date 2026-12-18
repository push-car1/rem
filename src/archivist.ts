import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

// A reviewed upstream case, not a general repository/command interface.
export const repository = "https://github.com/igorshubovych/markdownlint-cli";
export const fix = "5606033542fff4f91cedad1542c33ce02bd12fbf";
// Last reviewed upstream tip in the local Git snapshot, not a claim about live HEAD.
export const snapshot = "4433973f39407f4e8b5dbead4108f982265c5d01";
export const snapshotLock =
  "bd6805424e548879b5f75f23a7cb60bc4181e6301ff5087bbd0038927289481b";
export const expectedParent = "bcd2150442b2e9724a6d4bfa646686867a916f6e";
export const lockHash =
  "86dbf262c383757c2990cb90a709c3dd7fcf0edfa39b2f6a4f4d57c79f0afb1c";
export const scenario = {
  category: "HISTORICAL_REPLAY",
  title: "configuration file error is not masked by lint errors",
  cwd: "/work/test",
  argv: [
    "node",
    "../markdownlint.js",
    "--config",
    "non-existent-file-path.yaml",
    "incorrect.md",
  ],
  expected: { exit: 4, stdoutEmpty: true, missingConfig: true, lintErrors: 0 },
  source: "test/test.js:451-457",
  generatedVariation: "NOT_RUN",
} as const;
export const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

function git(...args: string[]) {
  return execFileSync(
    "/usr/bin/git",
    [
      "--git-dir=.rem/markdownlint.git",
      "-c",
      "core.hooksPath=/dev/null",
      ...args,
    ],
    {
      env: {
        PATH: "/usr/bin:/bin",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_NO_REPLACE_OBJECTS: "1",
        GIT_NO_LAZY_FETCH: "1",
        GIT_TERMINAL_PROMPT: "0",
      },
      encoding: "utf8",
      timeout: 10000,
      maxBuffer: 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
}
export function blob(revision: string, path: string) {
  if (revision !== fix && revision !== expectedParent && revision !== snapshot)
    throw new Error("Unapproved revision");
  return git("cat-file", "blob", `${revision}:${path}`);
}
export function files(revision: string) {
  return {
    "markdownlint.js": blob(revision, "markdownlint.js"),
    "package.json": blob(revision, "package.json"),
    LICENSE: blob(revision, "LICENSE"),
  };
}
export function fingerprint(parent: string, fixtureHash: string) {
  return sha256(
    JSON.stringify([repository, parent, fix, scenario, fixtureHash]),
  );
}

export function archiveCase() {
  git("fsck", "--strict", "--no-dangling");
  const [parent, date, subject] = git("show", "-s", "--format=%P%n%aI%n%s", fix)
    .trim()
    .split("\n");
  if (
    parent !== expectedParent ||
    !date ||
    subject !==
      "fix: keep the configuration-error exit code when files have lint errors (#689)"
  )
    throw new Error("Unexpected historical origin");
  const changed = git("diff-tree", "-r", "--no-commit-id", "--name-only", fix)
    .trim()
    .split("\n");
  if (changed.join() !== "markdownlint.js,test/test.js")
    throw new Error("Unexpected fix scope");
  const testSource = blob(fix, "test/test.js");
  const assertion = testSource.split("\n").slice(450, 457).join("\n");
  if (
    !assertion.includes(scenario.title) ||
    !assertion.includes("t.is(error.exitCode, 4)") ||
    blob(parent, "test/test.js").includes(scenario.title)
  )
    throw new Error("Missing upstream regression evidence");
  const fixture = blob(fix, "test/incorrect.md");
  const fixtureHash = sha256(fixture);
  for (const revision of [parent, fix]) {
    if (
      sha256(blob(revision, "package-lock.json")) !== lockHash ||
      blob(revision, "test/incorrect.md") !== fixture
    )
      throw new Error("Incompatible historical inputs");
  }
  const affected = changed.map((path) => ({
    path,
    before: sha256(blob(parent, path)),
    after: sha256(blob(fix, path)),
  }));
  const patch = git(
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    parent,
    fix,
    "--",
    "markdownlint.js",
  );
  const origin = {
    repository,
    fix,
    parent,
    date,
    subject,
    license: "MIT © 2016–2020 Igor Shubovych",
    affected,
    lockHash,
    fixture: "test/incorrect.md",
    fixtureHash,
    assertionHash: sha256(assertion),
    upstreamPatch: {
      source: "markdownlint.js",
      sha256: sha256(patch),
      diff: patch,
    },
  };
  return { discoveryId: fingerprint(parent, fixtureHash), origin };
}
export type HistoricalCase = ReturnType<typeof archiveCase>;
