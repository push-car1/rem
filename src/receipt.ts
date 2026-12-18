import { randomUUID } from "node:crypto";
import { writeFileSync, renameSync } from "node:fs";
import { scenario, sha256, type HistoricalCase } from "./archivist.ts";
import { classify, type Trial } from "./experimenter.ts";
import { fence, image } from "./isolation.ts";
import { harnessHash } from "./target.ts";

export const version = "rem.historical.v1";
export function receipt(
  history: HistoricalCase,
  trials: Trial[],
  shift: string,
  run: string,
  checkpoints: string[],
) {
  const decision = classify(history, trials);
  return {
    ...history,
    shift,
    workflow: { version, run, checkpoints },
    created: new Date().toISOString(),
    scenario,
    environment: {
      engine: "rootless Podman",
      image,
      flags: fence("experiment"),
      harnessHash,
      dependencies: "SHA-512 verified lockfile archives, no lifecycle scripts",
    },
    reproduction: {
      command: "npm run rem -- replay",
      method:
        "Isolated CLI replay of the upstream assertion, not the full AVA suite",
      trials,
    },
    testIntegrity: {
      fixture: history.origin.fixtureHash,
      upstreamAssertion: history.origin.assertionHash,
      oracle: sha256(JSON.stringify(scenario)),
      harness: harnessHash,
    },
    repair: {
      tirionSession: "NOT_RUN",
      proposedPatch: "NOT_RUN",
      source: "Upstream correction only; see origin.upstreamPatch",
    },
    quality: {
      project: "NOT_CONFIGURED",
      revision: history.origin.fix,
      analysis: "NOT_RUN",
      gate: "NOT_VERIFIED",
    },
    decision,
    reason:
      decision === "HISTORICAL_REPRODUCED"
        ? "The parent masked the configuration failure twice; the upstream fix preserved exit 4 twice."
        : "Results did not establish a repeatable historical failure and correction.",
    newDiscovery: false,
    pr: "NOT_APPLICABLE",
    humanAction:
      "Review historical evidence only; no REM repair or publication.",
  };
}
export type DreamReceipt = ReturnType<typeof receipt>;

export function markdown(r: DreamReceipt) {
  const { origin: o } = r;
  return `# REM · Dream Receipt — ${r.decision}

**Historical replay, not a new discovery.** ${r.reason}

- Discovery: \`${r.discoveryId}\`
- Shift: \`${r.shift}\` · ${r.created}
- Omega: \`${r.workflow.run}\` · ${r.workflow.version}
- Origin: [markdownlint-cli](${o.repository}) · ${o.license}
- ${o.subject} · ${o.date}
- Parent: \`${o.parent}\`
- Fix: \`${o.fix}\`

## ${r.scenario.title}

Upstream ${r.scenario.source} expects exit 4, empty stdout, the missing-config diagnostic and no lint errors. No generated variation.

\`cd ${r.scenario.cwd} && ${r.scenario.argv.join(" ")}\` (inside the container)

| Trial | Exit | Missing config | Lint errors | Stdout empty | Assertion |
| --- | ---: | --- | ---: | --- | --- |
${r.reproduction.trials.map((t) => `| ${t.task} | ${t.exit} | ${t.missingConfig} | ${t.lintErrors} | ${t.stdoutEmpty} | ${t.verdict} |`).join("\n")}

${r.reproduction.method}. Image: \`${r.environment.image}\`. Fixture SHA-256: \`${o.fixtureHash}\`.

## Upstream correction, not a REM patch

${o.affected.map((f) => `- \`${f.path}\`: \`${f.before}\` → \`${f.after}\``).join("\n")}

\`\`\`diff
${o.upstreamPatch.diff}\`\`\`

Tirion repair: ${r.repair.proposedPatch}. SonarQube: ${r.quality.gate}. PR: ${r.pr}.
${r.humanAction}

Run \`${r.reproduction.command}\` to retrieve the persisted receipt. See the paired JSON for per-attempt timestamps, output hashes, test integrity and checkpoint IDs.
`;
}
export function exportReceipt(r: DreamReceipt) {
  return exportArtifacts(r.discoveryId, [
    ["json", JSON.stringify(r, null, 2) + "\n"],
    ["md", markdown(r)],
  ]);
}
export function exportArtifacts(
  id: string,
  artifacts: Array<["md" | "json" | "test.mjs", string]>,
) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error("Invalid artifact ID");
  const base = `.rem/dream-${id}`;
  for (const [extension, text] of artifacts) {
    const temp = `.rem/${randomUUID()}.tmp`;
    writeFileSync(temp, text, { flag: "wx", mode: 0o600 });
    renameSync(temp, `${base}.${extension}`);
  }
  return base;
}
