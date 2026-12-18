import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { probe, podman } from "../src/isolation.ts";
import { openState } from "../src/state.ts";

// Exercise the controller and real private storage, never a host engine or model.
const engine = vi.hoisted(() => ({
  spawnSync: vi.fn(),
  execFileSync: vi.fn(),
  execFile: vi.fn(),
}));
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  ...engine,
}));
// Match the simulated rootless user's ownership on root-run test hosts too.
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    lstatSync: (path: string, options?: { throwIfNoEntry: boolean }) => {
      const stat = fs.lstatSync(path, options);
      if (stat?.uid === 0) stat.uid = 1000;
      return stat;
    },
  };
});
const cwd = process.cwd();
const argv = process.argv;
const script = resolve("src/tirion.ts");
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rem-probes-"));
  process.chdir(root);
  vi.spyOn(process, "getuid").mockReturnValue(statSync(root).uid || 1000);
});
afterEach(() => {
  process.argv = argv;
  process.chdir(cwd);
  vi.restoreAllMocks();
  vi.resetAllMocks();
  rmSync(root, { recursive: true });
});

function rootless() {
  engine.spawnSync.mockReturnValueOnce({ status: 0, stdout: "true v2" });
}

test("a rootful engine is rejected before state or a worker is created", () => {
  engine.spawnSync.mockReturnValueOnce({ status: 0, stdout: "false v2" });
  expect(() => probe("coding")).toThrow("Rootless Podman");
  expect(engine.spawnSync).toHaveBeenCalledTimes(1);
  expect(readdirSync(root)).toEqual([]);
});

test.each([
  {
    role: "experiment",
    status: 0,
    stdout: "isolated\n",
    signal: null,
    record: "passed",
  },
  {
    role: "coding",
    status: 0,
    stdout: "unexpected",
    signal: null,
    record: "failed",
  },
  {
    role: "experiment",
    status: 1,
    stdout: "isolated",
    signal: null,
    record: "failed",
  },
  {
    role: "coding",
    status: null,
    stdout: "",
    signal: "SIGKILL",
    record: "uncertain",
  },
] as const)(
  "probe records $record for $role (exit $status) and clears its private scratch area",
  (result) => {
    rootless();
    engine.spawnSync.mockReturnValueOnce({
      ...result,
      stderr: "EACCES secret-canary",
    });
    if (result.record === "passed")
      expect(probe(result.role).result).toBe("PASS");
    else
      expect(() => probe(result.role)).toThrow(
        /Isolation denied: exit (0|1|null), EACCES$/,
      );
    const [command, args, options] = engine.spawnSync.mock.calls[1]!;
    expect(command).toBe(podman);
    expect(args).toEqual(
      expect.arrayContaining([
        "--network=none",
        "--unsetenv-all",
        "--read-only",
        "--pull=never",
      ]),
    );
    expect(
      args.some(
        (arg: string) =>
          arg.startsWith("--volume") || arg.startsWith("--mount"),
      ),
    ).toBe(false);
    expect(options.input.toString()).toBe("export const ok = true;");
    expect(readdirSync(".rem").some((name) => name.startsWith("canary-"))).toBe(
      false,
    );
    const db = openState();
    try {
      expect(db.prepare("SELECT status,kind FROM attempts").all()).toEqual([
        {
          status: result.record,
          kind: result.role === "coding" ? "diagnostic" : "experiment",
        },
      ]);
    } finally {
      db.close();
    }
  },
);

test("invalid build identity blocks Tirion and removes its binary-only context", async () => {
  rootless();
  const binary = join(root, "tirion");
  writeFileSync(binary, "\x7fELFfixture", { mode: 0o700 });
  let context = "";
  engine.execFileSync.mockImplementationOnce((command, args) => {
    expect(command).toBe(podman);
    expect(args).toEqual(
      expect.arrayContaining(["build", "--network=none", "--pull=never"]),
    );
    context = args.at(-1);
    expect(statSync(context).mode & 0o777).toBe(0o700);
    expect(new Set(readdirSync(context))).toEqual(
      new Set(["Containerfile", "tirion"]),
    );
    expect(readFileSync(join(context, "tirion"))).toEqual(readFileSync(binary));
    writeFileSync(join(context, "id"), "not-an-image-id");
  });
  process.argv = [process.execPath, script, binary];
  await expect(import("../src/tirion.ts")).rejects.toThrow(
    "Unexpected image ID",
  );
  expect(engine.execFileSync).toHaveBeenCalledTimes(1);
  expect(engine.execFile).not.toHaveBeenCalled();
  expect(existsSync(context)).toBe(false);
});
