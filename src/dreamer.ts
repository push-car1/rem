import {
  blob,
  fix,
  scenario,
  sha256,
  snapshot,
  type HistoricalCase,
} from "./archivist.ts";

export type CaseName = "missing" | "malformed" | "clean" | "lint";
export const cases: Record<CaseName, readonly string[]> = {
  missing: scenario.argv.slice(1),
  malformed: [
    "../markdownlint.js",
    "--config",
    "malformed-config.yaml",
    "incorrect.md",
  ],
  clean: ["../markdownlint.js", "clean.md"],
  lint: ["../markdownlint.js", "incorrect.md"],
};

// Cross the invalid config from one upstream test with the linting input from
// the other. Never interpret upstream test code or accept repository argv.
export function dream(history: HistoricalCase, read = blob) {
  const { parent, fixtureHash, assertionHash } = history.origin;
  const suite = read(fix, "test/test.js");
  const start = suite.indexOf(
    "test('error on malformed YAML configuration file'",
  );
  const evidence = suite.slice(start, suite.indexOf("\n});", start) + 4);
  if (
    start < 0 ||
    !evidence.includes("['--config', 'malformed-config.yaml', 'correct.md']") ||
    !evidence.includes("t.is(error.exitCode, 4)") ||
    !evidence.includes("Unable to parse") ||
    !suite.includes(
      "['--config', 'non-existent-file-path.yaml', 'incorrect.md']",
    )
  )
    throw new Error("Unsupported evidence");
  const configHash = sha256(read(fix, "test/malformed-config.yaml"));
  for (const rev of [parent, fix, snapshot]) {
    if (
      sha256(read(rev, "test/malformed-config.yaml")) !== configHash ||
      sha256(read(rev, "test/incorrect.md")) !== fixtureHash
    )
      throw new Error("Variation fixture mismatch");
  }
  const test = {
    name: "Malformed YAML must stop linting before a lint error masks exit 4",
    cwd: "/work/test",
    argv: ["node", ...cases.malformed],
    expected: {
      exit: 4,
      emptyStdout: true,
      diagnostic: "Unable to parse",
      lintErrors: 0,
    },
    inputs: {
      "incorrect.md": fixtureHash,
      "malformed-config.yaml": configHash,
    },
    evidence: {
      file: "test/test.js",
      missingWithLint: assertionHash,
      malformedWithClean: sha256(evidence),
    },
    rationale:
      "The upstream malformed YAML test requires exit 4 on clean Markdown; #689 requires configuration failure to take precedence over lint errors. Combine both inputs.",
  };
  const testHash = sha256(JSON.stringify(test));
  return {
    test,
    testHash,
    fingerprint: sha256(
      JSON.stringify([history.discoveryId, snapshot, testHash]),
    ),
  };
}
export type Variation = ReturnType<typeof dream>;

// Standalone preventive test for the upstream suite. It is an artifact, never run on the host.
export function regression() {
  return `import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

test('malformed YAML takes precedence over lint errors', () => {
  const result = spawnSync(process.execPath, ${JSON.stringify(cases.malformed)}, {
    cwd: new URL('.', import.meta.url), encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL'
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  assert.equal(result.status, 4);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^Cannot read or parse config file 'malformed-config\\.yaml': Unable to parse 'malformed-config\\.yaml'; Parser 0:/);
  assert.doesNotMatch(result.stderr, /error MD\\d{3}/);
});
`;
}
