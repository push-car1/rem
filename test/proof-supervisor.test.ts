import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Exercise the supervisor from a simulated checkout. No worker, production
// directory, Git subprocess or controller launch is available to this test.
const fake = vi.hoisted(() => ({
  script: "",
  spawn: vi.fn(),
  manifest: vi.fn(),
  inspect: vi.fn(),
  audit: vi.fn(),
}));
vi.mock("node:url", async (original) => {
  const mod = await original<typeof import("node:url")>();
  return {
    ...mod,
    fileURLToPath: (url: string) =>
      String(url).endsWith("/src/podman-proof.ts")
        ? fake.script
        : mod.fileURLToPath(url),
  };
});
vi.mock("node:child_process", () => ({ spawnSync: fake.spawn }));
vi.mock("../src/isolation.ts", () => ({
  engineEnv: () => ({ PATH: "/usr/bin:/bin" }),
}));
vi.mock("../src/trial.ts", () => ({ trial: vi.fn() }));
vi.mock("../src/paths.ts", () => ({ directory: vi.fn() }));
vi.mock("../src/proof-state.ts", () => ({
  productionManifest: fake.manifest,
  productionPreflight: () => ["unchanged"],
  prepareProofRoot: () => join(process.cwd(), ".rem/podman-proof-123456"),
  verifyInputs: vi.fn(),
}));
vi.mock("../src/proof-evidence.ts", () => ({
  boundary: 11,
  proofInputs: () => ({ variation: { fingerprint: "case" } }),
  inspectProof: fake.inspect,
}));
vi.mock("../src/proof-workers.ts", () => ({
  workerPreflight: vi.fn(),
  auditWorkers: fake.audit,
}));
const original = {
  cwd: process.cwd(),
  argv: process.argv,
  flags: process.execArgv,
  exitCode: process.exitCode,
};
let root: string;
let proof: string;
beforeEach(() => {
  vi.resetModules();
  root = mkdtempSync(join(tmpdir(), "rem-supervisor-"));
  proof = join(root, ".rem/podman-proof-123456");
  mkdirSync(join(proof, ".rem"), { recursive: true, mode: 0o700 });
  process.chdir(root);
  fake.script = join(root, "src/podman-proof.ts");
  process.argv = [process.execPath, fake.script, "--supervised"];
  process.execArgv = [];
  process.exitCode = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  if (!process.getuid!()) vi.spyOn(process, "getuid").mockReturnValue(1000);
  fake.manifest.mockReturnValue(["unchanged"]);
  fake.audit
    .mockReturnValueOnce(Array(11).fill("before"))
    .mockReturnValueOnce(Array(15).fill("after"));
});
afterEach(() => {
  process.chdir(original.cwd);
  process.argv = original.argv;
  process.execArgv = original.flags;
  process.exitCode = original.exitCode;
  vi.restoreAllMocks();
  vi.resetAllMocks();
  rmSync(root, { recursive: true });
});
const interrupted = {
  signal: "SIGKILL",
  stdout: "candidate-malformed-2 committed\n",
};
test("supervisor accepts only a confirmed kill, then restores once in the same directory under the remaining deadline", async () => {
  let started: string;
  fake.spawn
    .mockImplementationOnce(() => {
      started = new Date().toISOString();
      return interrupted;
    })
    .mockReturnValueOnce({
      status: 0,
      stdout: JSON.stringify({
        cached: false,
        decision: "PREVENTIVE_REGRESSION",
      }),
    });
  fake.inspect.mockImplementation((_input, before) => ({
    shift: "one",
    started,
    steps: Array(before ? 7 : 4),
    run: before ? "second" : "first",
  }));
  await import("../src/podman-proof.ts");
  expect(process.exitCode).toBe(0);
  expect(fake.spawn).toHaveBeenCalledTimes(2);
  const [first, second] = fake.spawn.mock.calls;
  expect(first![1]).toEqual([fake.script, "--interrupt"]);
  expect(second![1]).toEqual([join(root, "src/cli.ts"), "trial"]);
  for (const call of [first!, second!]) {
    expect(call[2].cwd).toBe(proof);
    expect(call[2].timeout).toBeLessThanOrEqual(180000);
    expect(call[2].timeout).toBeGreaterThan(0);
  }
  expect(
    JSON.parse(readFileSync(join(proof, "verified.json"), "utf8")).report,
  ).toMatchObject({ additional: 4, experiments: 15 });
  expect(process.cwd()).toBe(root);
});
test.each(["unmarked", "timeout", "accounting", "production"])(
  "%s failure never launches a second controller",
  async (reason) => {
    fake.spawn.mockReturnValueOnce(
      reason === "unmarked"
        ? { ...interrupted, stdout: "" }
        : reason === "timeout"
          ? { ...interrupted, error: new Error("timeout") }
          : interrupted,
    );
    fake.inspect.mockImplementation(() => ({
      started: new Date().toISOString(),
    }));
    if (reason === "accounting")
      fake.audit.mockReset().mockImplementation(() => {
        throw new Error("missing events");
      });
    if (reason === "production")
      fake.manifest
        .mockReturnValueOnce(["unchanged"])
        .mockReturnValue(["changed"]);
    await import("../src/podman-proof.ts");
    expect(process.exitCode).toBe(1);
    expect(fake.spawn).toHaveBeenCalledTimes(1);
    expect(fake.manifest).toHaveBeenLastCalledWith(join(root, ".rem"));
    expect(process.cwd()).toBe(root);
  },
);
