import {
  sha256,
  snapshot,
  snapshotLock,
  type HistoricalCase,
} from "./archivist.ts";
import { cases, regression, type Variation } from "./dreamer.ts";
import { decision, seal, type Evidence, type guardEdit } from "./guardian.ts";
import { harnessHash } from "./target.ts";
import { fence, image } from "./isolation.ts";
import { oauthProof } from "./oauth-proof.ts";
import { gate } from "./gate.ts";
import { exportArtifacts } from "./receipt.ts";

export const trialVersion = "rem.trial.v1";
const explanations = {
  PREVENTIVE_REGRESSION:
    "Failure reproduced on the historical parent only. Keep the generated regression test for review. No current defect claimed.",
  REPRODUCIBLE_SNAPSHOT_FAILURE:
    "The pinned target also fails. Review for prior reports before claiming novelty; no repair of the snapshot is verified.",
  REPAIR_UNVERIFIED:
    "The snapshot passed, but verification of the historical repair is incomplete or failed.",
  INCONCLUSIVE:
    "Evidence does not establish a repeatable historical failure and correction. Do not publish.",
};
export function makeTrialReceipt(
  history: HistoricalCase,
  variation: Variation,
  evidence: Evidence[],
  patch: ReturnType<typeof guardEdit>["patch"] | undefined,
  context: {
    shift: string;
    started: string;
    run: string;
    checkpoints: string[];
  },
) {
  const { shift, started, run, checkpoints } = context;
  const testSeal = seal(variation);
  const classification = decision(evidence, testSeal, patch?.afterHash);
  const generated = regression();
  return {
    discoveryId: variation.fingerprint,
    shift,
    started,
    ended: new Date().toISOString(),
    workflow: { version: trialVersion, run, checkpoints },
    historicalReceipt: history.discoveryId,
    origin: history.origin,
    snapshot,
    snapshotLock,
    scenario: variation.test,
    regression: {
      path: "test/rem.test.mjs",
      source: generated,
      sha256: sha256(generated),
    },
    testIntegrity: {
      seal: testSeal,
      scenario: variation.testHash,
      harness: harnessHash,
      verified:
        evidence.length > 0 && evidence.every((t) => t.seal === testSeal),
    },
    reproduction: {
      command: "npm run rem -- trial",
      cwd: "/work/test",
      args: {
        ...cases,
        regression: ["--test", "--test-reporter=tap", "rem.test.mjs"],
      },
      image,
      flags: fence("experiment"),
      evidence,
    },
    repair: {
      base: history.origin.parent,
      method: patch ? "HISTORICAL_UPSTREAM_ADAPTATION" : "NOT_RUN",
      patch: patch ?? null,
      tirionSession: "NOT_RUN",
      inference: oauthProof.state,
      requires: oauthProof.requires,
    },
    quality: {
      revision: snapshot,
      analysis: "NOT_RUN",
      gate: gate({ project: "", sha: snapshot, analysis: "" }),
    },
    decision: classification,
    newDiscovery:
      classification === "REPRODUCIBLE_SNAPSHOT_FAILURE"
        ? "NOT_VERIFIED"
        : false,
    reason: explanations[classification],
    publication: "BLOCKED",
    pr: "NOT_RUN",
    merged: false,
  };
}
export type TrialReceipt = ReturnType<typeof makeTrialReceipt>;
export function trialMarkdown(r: TrialReceipt) {
  return `# Dream Receipt · ${r.decision}

${r.reason}

**${r.scenario.name}** — ${r.scenario.rationale}

- ${r.origin.repository} · ${r.origin.license} · ${r.origin.subject}
- Parent: \`${r.origin.parent}\` · upstream fix: \`${r.origin.fix}\`
- Reviewed snapshot: \`${r.snapshot}\` (not a live HEAD check)
- Shift: \`${r.shift}\` · ${r.started} → ${r.ended}
- Omega: \`${r.workflow.run}\` · ${r.workflow.version}
- In \`${r.scenario.cwd}\`: \`${r.scenario.argv.join(" ")}\`
- Generated test: \`${r.regression.path}\` · SHA-256 \`${r.regression.sha256}\`

| Source | Test | Exit | Assertion |
| --- | --- | ---: | --- |
${r.reproduction.evidence.map((t) => `| ${t.stage} | ${t.check} | ${t.exit} | ${t.verdict} |`).join("\n")}

## Historical candidate only · ${r.repair.method}

\`\`\`diff
${r.repair.patch?.diff ?? ""}\`\`\`

Tirion: ${r.repair.tirionSession}. SonarQube: ${r.quality.gate}. Publication: ${r.publication}. No merge.
See the paired JSON for test content, hashes, checkpoints, attempt IDs, timestamps and the upstream correction.
`;
}
export function exportTrial(r: TrialReceipt) {
  return exportArtifacts(r.discoveryId, [
    ["json", JSON.stringify(r, null, 2) + "\n"],
    ["md", trialMarkdown(r)],
    ["test.mjs", r.regression.source],
  ]);
}
