import { sha256, expectedParent, fix, snapshot } from "./archivist.ts";
import { regression, type Variation, type CaseName } from "./dreamer.ts";
import { observe } from "./experimenter.ts";

export type Check = CaseName | "regression";
export type Stage = "parent" | "fix" | "snapshot" | "candidate";
export const revisions = {
  parent: expectedParent,
  fix,
  snapshot,
  candidate: expectedParent,
};
export const site = "      process.exitCode = exitCodes.unexpectedError;";
const replacements = [
  "      process.exit(exitCodes.unexpectedError);",
  "      return process.exit(exitCodes.unexpectedError);",
];

// Compare identifiers by code unit, independent of the controller locale.
function hasEditKeys(raw: object) {
  const keys = Object.keys(raw).sort((left, right) => {
    if (left === right) return 0;
    return left < right ? -1 : 1;
  });
  return (
    keys.length === 3 &&
    keys[0] === "after" &&
    keys[1] === "before" &&
    keys[2] === "path"
  );
}

// A single closed edit, not a general patch parser. Never accept a worker path
// as a filesystem argument or let its output select an executable or test.
export function guardEdit(base: string, expectedHash: string, raw: unknown) {
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    !hasEditKeys(raw)
  )
    throw new Error("Expected one source edit");
  const { path, before, after } = raw as Record<string, unknown>;
  if (
    path !== "markdownlint.js" ||
    before !== site ||
    typeof after !== "string" ||
    !replacements.includes(after)
  )
    throw new Error("Unauthorized edit");
  const lines = base.split("\n");
  if (
    sha256(base) !== expectedHash ||
    lines[85] !== before ||
    lines.filter((l) => l === before).length !== 1
  )
    throw new Error("Wrong source preimage");
  lines[85] = after;
  const source = lines.join("\n");
  return {
    source,
    patch: {
      path,
      beforeHash: expectedHash,
      afterHash: sha256(source),
      diff: `--- a/${path}\n+++ b/${path}\n@@ -86,1 +86,1 @@\n-${before}\n+${after}\n`,
    },
  };
}
export function seal(variation: Variation) {
  if (sha256(JSON.stringify(variation.test)) !== variation.testHash)
    throw new Error("Test changed");
  return sha256(JSON.stringify([variation.testHash, sha256(regression())]));
}

export function assess(check: Check, status: number | null, raw: string) {
  // Reuse the bounded CLI envelope decoder. No log content reaches the receipt.
  const result = observe(status, raw);
  const { integrity, stderr, stdout } = JSON.parse(raw) as {
    integrity: boolean;
    stderr: string;
    stdout: string;
  };
  if (integrity !== true) throw new Error("Unverified test files");
  const lint = stderr
    .split("\n")
    .filter((line) =>
      /^incorrect\.md:\d+(:\d+)? error MD\d{3}\b/.test(line),
    ).length;
  const malformed = stderr.startsWith(
    "Cannot read or parse config file 'malformed-config.yaml': Unable to parse 'malformed-config.yaml'; Parser 0:",
  );
  const { exit, stdoutEmpty } = result;
  let verdict: typeof result.verdict = "INCONCLUSIVE";
  if (check === "missing") verdict = result.verdict;
  if (check === "malformed" && malformed && stdoutEmpty) {
    if (exit === 4 && lint === 0 && !/error MD\d{3}/.test(stderr))
      verdict = "PASS";
    if (exit === 1 && lint > 0) verdict = "FAIL";
  }
  if (
    check === "lint" &&
    exit === 1 &&
    stdoutEmpty &&
    lint > 0 &&
    stderr.trimEnd().split("\n").length === lint
  )
    verdict = "PASS";
  if (check === "clean" && exit === 0 && stdoutEmpty && !stderr)
    verdict = "PASS";
  if (
    check === "regression" &&
    !stderr &&
    stdout.includes("malformed YAML takes precedence over lint errors")
  ) {
    if (
      exit === 0 &&
      /^ok 1 - /m.test(stdout) &&
      /^# pass 1$/m.test(stdout) &&
      /^# fail 0$/m.test(stdout)
    )
      verdict = "PASS";
    if (
      exit === 1 &&
      /^not ok 1 - /m.test(stdout) &&
      stdout.includes("ERR_ASSERTION") &&
      /expected: 4\s+actual: 1\b/.test(stdout)
    )
      verdict = "FAIL";
  }
  return { ...result, lintErrors: lint, malformed, verdict };
}
export type Evidence = ReturnType<typeof assess> & {
  stage: Stage;
  check: Check;
  attempt: number;
  revision: string;
  sourceHash: string;
  seal: string;
  started: string;
  ended: string;
};

export function decision(
  trials: Evidence[],
  sealHash: string,
  patchedHash?: string,
) {
  if (
    new Set(trials.map((t) => t.attempt)).size !== trials.length ||
    trials.some(
      (t) =>
        t.seal !== sealHash ||
        t.revision !== revisions[t.stage] ||
        t.verdict === "INCONCLUSIVE",
    )
  )
    return "INCONCLUSIVE";
  const match = (stage: Stage, check: Check, expected: "PASS" | "FAIL") => {
    const group = trials.filter((t) => t.stage === stage && t.check === check);
    return (
      group.length === (check === "malformed" ? 2 : 1) &&
      group.every(
        (t) =>
          t.verdict === expected &&
          t.sourceHash === group[0]!.sourceHash &&
          t.stderrHash === group[0]!.stderrHash,
      )
    );
  };
  if (
    !match("parent", "malformed", "FAIL") ||
    !match("parent", "regression", "FAIL") ||
    !match("fix", "malformed", "PASS") ||
    !match("fix", "regression", "PASS")
  )
    return "INCONCLUSIVE";
  if (
    match("snapshot", "malformed", "FAIL") &&
    match("snapshot", "regression", "FAIL")
  )
    return "REPRODUCIBLE_SNAPSHOT_FAILURE";
  if (
    !match("snapshot", "malformed", "PASS") ||
    !match("snapshot", "regression", "PASS")
  )
    return "INCONCLUSIVE";
  if (
    !patchedHash ||
    trials.some(
      (t) => t.stage === "candidate" && t.sourceHash !== patchedHash,
    ) ||
    !(["missing", "malformed", "regression", "clean", "lint"] as const).every(
      (check) => match("candidate", check, "PASS"),
    )
  )
    return "REPAIR_UNVERIFIED";
  return "PREVENTIVE_REGRESSION";
}
