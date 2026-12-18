import { SubagentSupervisor } from "@future-agi/omega-core/subagents";
import type { Sandbox, SandboxCommandResult } from "@future-agi/omega-core";
import { execFile, execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { directory, readRegular, withPrivateTemp } from "./paths.ts";
import { fileURLToPath } from "node:url";
import {
  engineEnv,
  fence,
  image,
  podman,
  requireRootless,
} from "./isolation.ts";
import { openState } from "./state.ts";
import { Ledger } from "./limits.ts";

export function readExecutable(path: string) {
  if (!isAbsolute(path) || resolve(path) !== path || path.includes("\0"))
    throw new Error("Expected a canonical absolute executable path");
  const file = join(directory(dirname(path)), basename(path));
  const binary = readRegular(
    file,
    (stat) =>
      (stat.uid === 0 || stat.uid === process.getuid?.()) &&
      (stat.mode & 0o022) === 0 &&
      (stat.mode & 0o111) !== 0,
  );
  if (binary.subarray(0, 4).toString() !== "\x7fELF")
    throw new Error("Expected the actual Linux Tirion binary, not a launcher");
  return binary;
}

// A local-only binary layer. Never send the project, home, or a target checkout to the builder.
function provision(path: string) {
  const binary = readExecutable(path);
  const sha256 = createHash("sha256").update(binary).digest("hex");
  return withPrivateTemp("tirion", (context) => {
    writeFileSync(join(context, "tirion"), binary, { mode: 0o755 });
    writeFileSync(
      join(context, "Containerfile"),
      `FROM ${image}\nCOPY --chmod=0555 tirion /usr/local/bin/tirion\n`,
    );
    execFileSync(
      podman,
      [
        "build",
        "--network=none",
        "--pull=never",
        "--iidfile",
        join(context, "id"),
        context,
      ],
      { env: engineEnv(), timeout: 90000, stdio: "pipe" },
    );
    const id = readRegular(join(context, "id"), (stat) => stat.size <= 128)
      .toString("utf8")
      .trim();
    if (!/^(sha256:)?[a-f0-9]{64}$/.test(id))
      throw new Error("Unexpected image ID");
    return { id, sha256 };
  });
}
const modes = {
  paths: ["storage", "paths", "--json"],
  status: [
    "--prompt",
    "-",
    "--format",
    "result-json",
    "--prompt-permission-mode",
    "fail-on-ask",
  ],
} as const;
type Mode = keyof typeof modes;
const denied = async () => {
  throw new Error("No controller filesystem access");
};
function transport(
  id: string,
  mode: Mode,
  holdStdin: boolean,
  stopped: () => void,
): Sandbox {
  return {
    mode: "docker",
    readFile: denied,
    writeFile: denied,
    listFiles: denied,
    async run(cmd) {
      if (
        cmd.command !== "tirion" ||
        JSON.stringify(cmd.args) !== JSON.stringify(modes[mode]) ||
        cmd.stdin !== "/status"
      )
        throw new Error("Unapproved command");
      const timeoutMs = Math.min(20000, cmd.timeoutMs ?? 20000);
      const name = `rem-${randomUUID()}`;
      const args = [
        ...fence("coding"),
        "--interactive",
        `--name=${name}`,
        "--entrypoint=/usr/local/bin/tirion",
        id,
        ...modes[mode],
      ];
      return new Promise<SandboxCommandResult>((done, reject) => {
        const child = execFile(
          podman,
          args,
          {
            env: engineEnv(),
            timeout: timeoutMs,
            maxBuffer: 512 * 1024,
            killSignal: "SIGKILL",
            signal: cmd.signal,
          },
          (err, stdout, stderr) => {
            const cancelled = cmd.signal?.aborted ?? false;
            const timedOut = !cancelled && !!err?.killed;
            if (cancelled || timedOut) {
              try {
                execFileSync(podman, ["kill", name], {
                  env: engineEnv(),
                  timeout: 5000,
                  stdio: "ignore",
                });
                stopped();
              } catch {
                reject(new Error("Worker cleanup not confirmed"));
                return;
              }
            }
            done({
              exitCode: cancelled
                ? 130
                : typeof err?.code === "number"
                  ? err.code
                  : err
                    ? 1
                    : 0,
              stdout,
              stderr,
              timedOut,
              cancelled,
              timeoutMs,
            });
          },
        );
        child.stdin?.on("error", () => {});
        // Hold EOF for the two cancellation probes; Tirion waits for input.
        if (holdStdin) child.stdin?.write(cmd.stdin);
        else child.stdin?.end(cmd.stdin);
      });
    },
  };
}

// Project only known fields into evidence. Do not persist stdout, stderr or session transcripts.
export function inspect(mode: Mode, exitCode: number, stdout: string) {
  try {
    const parsed = JSON.parse(stdout);
    // These are worker-reported strings, never host paths. fence() gives each
    // container its own disposable /tmp tmpfs.
    if (mode === "paths")
      return exitCode === 0 &&
        Array.isArray(parsed?.data?.artifacts) &&
        parsed.data.tirion_home === "/tmp/tirion-home" &&
        typeof parsed.data.workspace_root === "string" &&
        /^\/tmp\/tirion-home\/workspaces\/work-[a-f0-9]{32}$/.test(
          parsed.data.workspace_root,
        )
        ? "PASS"
        : "FAIL";
    // /status is deliberately interactive-only in this CLI. A rejection proves
    // stdin transport and the error envelope, never successful coding.
    if (
      exitCode === 1 &&
      parsed.schema_version === 1 &&
      parsed.exit_code === 1 &&
      parsed.exit_classification === "failure" &&
      parsed.outcome?.status === "failed" &&
      parsed.model_steps === 0 &&
      typeof parsed.error === "string" &&
      parsed.error.includes(
        'cannot run "/status" with --prompt: it needs an interactive session',
      )
    )
      return "EXPECTED_REJECTION";
    return "FAIL";
  } catch {
    return "FAIL";
  }
}
async function smoke(path: string) {
  requireRootless();
  const db = openState();
  const supervisor = new SubagentSupervisor({ maxDepth: 1, maxConcurrent: 1 });
  try {
    const ledger = new Ledger(db);
    const worker = provision(path);
    const shift = randomUUID();
    for (const task of ["paths", "status", "timeout", "cancel"] as const) {
      const mode = task === "paths" ? "paths" : "status";
      const hold = task === "timeout" || task === "cancel";
      let killed = false;
      const { id } = ledger.reserve({ shift, task, kind: "diagnostic" });
      const session = await supervisor.start({
        profile: {
          id: "tirion",
          name: "Tirion offline",
          command: "tirion",
          runtime: "custom",
          args: modes[mode],
          timeoutMs: task === "timeout" ? 3000 : 20000,
        },
        task: "/status",
        stdin: "/status",
        sandbox: transport(worker.id, mode, hold, () => {
          killed = true;
        }),
        traceValueFree: true,
        previewChars: 0,
      });
      if (task === "cancel") {
        await new Promise((done) => setTimeout(done, 3000));
        await supervisor.cancel(session.id, "Day 1 cancellation probe");
      }
      const record = await supervisor.wait(session.id);
      const result = record.result;
      if (!result) throw new Error("Missing supervisor result");
      const outcome = hold
        ? killed &&
          record.status === (task === "cancel" ? "cancelled" : "timed_out")
          ? "EXPECTED_STOP"
          : "FAIL"
        : inspect(mode, result.exitCode, result.stdout);
      ledger.finish(
        id,
        hold && !killed
          ? "uncertain"
          : result.timedOut
            ? "timeout"
            : outcome === "PASS"
              ? "passed"
              : "failed",
      );
      console.log(
        JSON.stringify({
          task,
          killed,
          shift,
          worker,
          session: record.id,
          status: record.status,
          exit: result.exitCode,
          outcome,
          stdoutBytes: result.evidence.stdoutBytes,
          stderrBytes: result.evidence.stderrBytes,
          reason:
            result.stderr.match(
              /not configured|permission denied|No such file|provider|authentication|not found|not supported|credentials|setup required/i,
            )?.[0] ?? null,
        }),
      );
      if (outcome === "FAIL") {
        process.exitCode = 1;
        break;
      }
    }
  } finally {
    supervisor.dispose();
    db.close();
  }
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  if (!process.argv[2])
    throw new Error("Provide the absolute path of a trusted Tirion executable");
  await smoke(process.argv[2]);
}
