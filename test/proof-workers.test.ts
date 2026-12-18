import { afterEach, expect, test, vi } from "vitest";
import type { Evidence } from "../src/guardian.ts";
import { image, podman } from "../src/isolation.ts";
import {
  auditWorkers,
  matchWorkers,
  workerPreflight,
} from "../src/proof-workers.ts";

const engine = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawnSync: engine }));
const imageID = "c".repeat(64);
const ids = ["a".repeat(64), "b".repeat(64)];
const evidence = [0, 1].map((i) => ({
  started: `2026-01-01T00:00:0${i}.000Z`,
  ended: `2026-01-01T00:00:0${i}.900Z`,
})) as Evidence[];
const starts = ids.map(
  (id, i) =>
    `start|${id}|${Date.parse(evidence[i]!.started) + 100}000000|${image}`,
);
const events = starts.join("\n");
afterEach(() => {
  engine.mockReset();
  vi.restoreAllMocks();
});
function response(stdout: string) {
  engine.mockReturnValueOnce({ status: 0, stdout });
}

test("independent Podman audit reads only the dedicated store and correlates every start with a distinct experiment", () => {
  vi.spyOn(process, "getuid").mockReturnValue(1000);
  for (const answer of ["true v2", "", "journald", "", imageID, "", "", events])
    response(answer);
  const window = workerPreflight();
  expect(auditWorkers(window, evidence, ids.slice(0, 1))).toEqual(ids);
  expect(
    engine.mock.calls.every(
      ([command, args]) =>
        command === podman && !args.includes("run") && !args.includes("pull"),
    ),
  ).toBe(true);
  expect(engine.mock.calls.at(-1)![1]).toContain(window.since);
  response("");
  response(events);
  expect(() => auditWorkers(window, evidence, [ids[1]!])).toThrow(
    "history changed",
  );
});

test.each([
  "",
  starts[0]!,
  `${events}\n${starts[1]}`,
  events.replace(ids[1]!, ids[0]!),
  events.replace(image, "wrong-image"),
  starts.slice().reverse().join("\n"),
  events.replace("start", "restart"),
  "redacted",
])(
  "absent, extra, repeated or uncorrelated executions fail closed %#",
  (log) => {
    expect(() => matchWorkers(log, imageID, evidence)).toThrow();
  },
);

test("disabled events or leftover containers disallow the proof", () => {
  vi.spyOn(process, "getuid").mockReturnValue(1000);
  for (const answer of ["true v2", "", "none"]) response(answer);
  expect(workerPreflight).toThrow("events unavailable");
  response("busy");
  expect(() => auditWorkers({ id: imageID, since: "now" }, evidence)).toThrow(
    "idle",
  );
});
