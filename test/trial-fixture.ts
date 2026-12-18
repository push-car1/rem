// Only Git input and the Podman boundary are synthetic. The workflow, ledger,
// generated regression, proposal, Guardian and receipt code are real.
export function archiveFixture(api: typeof import("../src/archivist.ts")) {
  const { sha256, expectedParent: parent, fix } = api;
  const base =
    "\n".repeat(85) + "      process.exitCode = exitCodes.unexpectedError;\n";
  const suite = `test('error on malformed YAML configuration file', t => {
    ['--config', 'malformed-config.yaml', 'correct.md'];
    t.is(error.exitCode, 4); // Unable to parse
});
['--config', 'non-existent-file-path.yaml', 'incorrect.md']`;
  const fixtureHash = sha256("incorrect");
  return {
    ...api,
    blob(revision: string, path: string) {
      if (path === "test/test.js") return suite;
      if (path === "test/incorrect.md") return "incorrect";
      if (path === "test/malformed-config.yaml") return "malformed";
      if (path === "markdownlint.js")
        return revision === parent ? base : revision;
      throw new Error("Unexpected fixture path");
    },
    archiveCase() {
      return {
        discoveryId: api.fingerprint(parent, fixtureHash),
        origin: {
          repository: "fixture",
          fix,
          parent,
          date: "fixture",
          subject: "synthetic",
          license: "fixture",
          affected: [
            {
              path: "markdownlint.js",
              before: sha256(base),
              after: sha256(fix),
            },
          ],
          lockHash: api.lockHash,
          fixture: "test/incorrect.md",
          fixtureHash,
          assertionHash: sha256(suite),
          upstreamPatch: { source: "fixture", sha256: sha256(""), diff: "" },
        },
      };
    },
  };
}

export function workerResult(
  revision: string,
  replay: boolean,
  deadline: number,
  check: string,
  candidate?: string,
) {
  if (!replay || deadline <= Date.now()) throw new Error("Invalid experiment");
  const failing =
    revision === "bcd2150442b2e9724a6d4bfa646686867a916f6e" && !candidate;
  const lint = "incorrect.md:1:1 error MD001/heading-increment fixture\n";
  const malformed =
    "Cannot read or parse config file 'malformed-config.yaml': Unable to parse 'malformed-config.yaml'; Parser 0: fixture\n";
  const test = "1 - malformed YAML takes precedence over lint errors\n";
  const results: Record<string, [number, string, string]> = {
    malformed: failing ? [1, "", malformed + lint] : [4, "", malformed],
    regression: failing
      ? [1, `not ok ${test}ERR_ASSERTION\nexpected: 4\nactual: 1\n`, ""]
      : [0, `ok ${test}# pass 1\n# fail 0\n`, ""],
    missing: [
      4,
      "",
      "Cannot read or parse config file 'non-existent-file-path.yaml': ENOENT: no such file or directory, open '/work/test/non-existent-file-path.yaml'\n",
    ],
    lint: [1, "", lint],
    clean: [0, "", ""],
  };
  const [exit, stdout, stderr] = results[check]!;
  return {
    status: 0,
    signal: null,
    stdout: JSON.stringify({
      node: "v22.23.1",
      integrity: true,
      exit,
      stdout,
      stderr,
    }),
  };
}
