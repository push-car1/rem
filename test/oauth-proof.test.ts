import { test, expect } from "vitest";
import { oauthProof } from "../src/oauth-proof.ts";

test("prepared subscription probe is inert, single-request and tool-free", () => {
  expect(oauthProof).toMatchObject({
    state: "BLOCKED",
    provider: "openai_codex",
    fallback: false,
    maxAdditionalUsd: 0,
    retryLimit: 0,
  });
  expect(oauthProof.requires).toHaveLength(3);
  const args: readonly string[] = oauthProof.args;
  for (const [flag, value] of Object.entries({
    "--build-provider-profile": "chatgpt",
    "--deny-tool": "*",
    "--max-model-requests": "1",
    "--timeout": "60",
    "--prompt-permission-mode": "fail-on-ask",
  }))
    expect(args[args.indexOf(flag) + 1]).toBe(value);
  expect(args).toEqual(
    expect.arrayContaining([
      "--allow-network=deny",
      "--no-subagents",
      "--no-memory-auto-save",
      "--ephemeral",
    ]),
  );
});
