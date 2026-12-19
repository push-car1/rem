import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { Socket } from "node:net";
import { client } from "../src/subscription-client.ts";
import { authStore } from "../src/auth-store.ts";
import { requiredScope } from "../src/oauth.ts";
import { openState } from "../src/state.ts";
import { proofModel, reserveSupervisedProof } from "../src/subscription.ts";

// All homes, keyring calls, terminal input and outbound HTTPS are isolated.
const fake = vi.hoisted(() => ({
  home: "",
  keyring: vi.fn(),
  https: vi.fn(),
  isolate: vi.fn(),
  dial: vi.fn(),
  close: vi.fn(),
  question: vi.fn(),
}));
vi.mock("node:os", async (original) => ({
  ...(await original<typeof import("node:os")>()),
  userInfo: () => ({ homedir: fake.home }),
}));
vi.mock("node:child_process", () => ({
  spawnSync: fake.keyring,
  spawn: vi.fn(),
}));
vi.mock("node:https", () => ({ request: fake.https }));
vi.mock("node:net", async (original) => ({
  ...(await original<typeof import("node:net")>()),
  connect: fake.dial,
}));
vi.mock("../src/subscription-boundary.ts", () => ({ isolate: fake.isolate }));
vi.mock("node:readline/promises", () => ({
  createInterface: () => ({ question: fake.question, close: vi.fn() }),
}));

const approval = "CREDITS OFF RELOAD OFF APPROVE ONE";
const args = ["--supervised", "1"];
const proofRoot = () => join(fake.home, ".rem-chatgpt/phase3");
let key: string;
let onSend: (body: string) => void;
let sent: string;
function account(
  scope = requiredScope,
  ttl = 3600000,
  access = "private-access",
) {
  const store = authStore();
  try {
    store.installation();
    const row = store.retain("oaiapp_fixture");
    if (!scope) return;
    const subject = "private-subject";
    store.replace(
      row,
      row.client,
      createHash("sha256").update(subject).digest("hex"),
      "AUTHORIZED",
      {
        subject,
        scope,
        nonce: "private-nonce",
        idToken: "private-id",
        access,
        refresh: "private-refresh",
        expires: Date.now() + ttl,
      },
    );
  } finally {
    store.close();
  }
  fake.keyring.mockClear();
}
function event(type: string, values = {}) {
  return `event: ${type}\r\ndata: ${JSON.stringify({ type, ...values })}\r\n\r\n`;
}
const delta = (delta: string) => event("response.output_text.delta", { delta });
function complete(text = "OFF_BY_ONE", change = {}) {
  return event("response.completed", {
    response: {
      status: "completed",
      model: proofModel,
      store: false,
      output: [
        {
          type: "message",
          status: "completed",
          role: "assistant",
          content: [{ type: "output_text", text }],
        },
      ],
      ...change,
    },
  });
}
const success =
  delta("OFF_BY_") + delta("ONE") + complete() + "data: [DONE]\n\n";
function reply(
  statusCode: number,
  body: string | Buffer,
  complete = true,
  mime?: string,
) {
  fake.https.mockImplementation((options, receive) => {
    const req = Object.assign(new EventEmitter(), {
      end(input: string) {
        sent = input;
        onSend(input);
        const bytes = Buffer.from(body);
        const stream = Readable.from([
          bytes.subarray(0, 10),
          bytes.subarray(10, 31),
          bytes.subarray(31),
        ]);
        receive(
          Object.assign(stream, {
            statusCode,
            complete,
            headers: {
              "content-type":
                mime ??
                (statusCode === 200
                  ? "text/event-stream; charset=utf-8"
                  : "application/json"),
            },
          }),
        );
      },
    });
    return req;
  });
}
beforeEach(() => {
  fake.home = mkdtempSync(join(tmpdir(), "rem-supervised-"));
  onSend = () => {};
  sent = "";
  key = "";
  fake.keyring.mockImplementation((_, [action], options) => {
    if (action === "store") key = options.input;
    return { status: 0, stdout: key };
  });
  fake.question.mockResolvedValue(approval);
  fake.isolate.mockImplementation(async () => {
    const channel = new Socket();
    const { promise, resolve } =
      Promise.withResolvers<Awaited<ReturnType<typeof client>>>();
    return {
      net: "net:[123]",
      channel,
      result: promise,
      authorize(bearer: string, deadline: number) {
        resolve(client(channel, bearer, () => deadline - Date.now()));
      },
      close() {
        channel.destroy();
        fake.close();
      },
    };
  });
  fake.dial.mockImplementation(() => {
    const peer = Object.assign(new EventEmitter(), {
      remoteAddress: "1.1.1.1",
      remotePort: 443,
      pipe: () => ({ pipe: vi.fn() }),
      destroy: vi.fn(),
    });
    queueMicrotask(() => peer.emit("connect"));
    return peer;
  });
  reply(200, success);
});
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  rmSync(fake.home, { recursive: true });
});
function row() {
  const db = openState(proofRoot());
  try {
    return db.prepare("SELECT * FROM subscription_proof").get()!;
  } finally {
    db.close();
  }
}
async function run(argv = args, tty = true, env = {}) {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const terminal = Object.fromEntries(
    ["stdin", "stdout", "stderr"].map((name) => [name, { isTTY: tty }]),
  );
  vi.stubGlobal("process", {
    ...process,
    ...terminal,
    env,
    execArgv: [],
    exitCode: 0,
    getuid: vi.fn(process.getuid).mockReturnValueOnce(1000),
    argv: [
      process.execPath,
      join(process.cwd(), "src/subscription-proof.ts"),
      ...argv,
    ],
  });
  try {
    vi.resetModules();
    await import("../src/subscription-proof.ts");
    return {
      code: process.exitCode,
      output: JSON.stringify([log.mock.calls, error.mock.calls]),
    };
  } finally {
    vi.unstubAllGlobals();
    log.mockRestore();
    error.mockRestore();
  }
}

test("only exact supervised approval on a trusted terminal may open the store", async () => {
  for (const argv of [
    [],
    ["--supervised"],
    ["--supervised", "2"],
    [...args, "--retry"],
  ])
    expect((await run(argv)).code).toBe(1);
  expect((await run(args, false)).code).toBe(1);
  expect((await run(args, true, { NODE_DEBUG: "http" })).code).toBe(1);
  expect(fake.question).not.toHaveBeenCalled();
  expect(fake.isolate).not.toHaveBeenCalled();
  fake.question.mockResolvedValueOnce("yes");
  expect((await run()).code).toBe(1);
  expect(fake.keyring).not.toHaveBeenCalled();
  expect(fake.https).not.toHaveBeenCalled();
  expect(existsSync(join(fake.home, ".rem-chatgpt"))).toBe(false);
});

test.each([
  ["", 3600000],
  ["openid profile email offline_access resource.invoke", 3600000],
  [requiredScope, -1],
  [requiredScope, 2000],
] as const)(
  "ineligible local account %# never dispatches or refreshes",
  async (scope, ttl) => {
    account(scope, ttl);
    expect((await run()).code).toBe(1);
    expect(fake.https).not.toHaveBeenCalled();
    expect(existsSync(proofRoot())).toBe(false);
  },
);

test("unavailable network isolation stops before the keyring, reservation and DNS", async () => {
  account();
  fake.isolate.mockRejectedValueOnce(new Error("private-isolation-detail"));
  const result = await run();
  expect(result.output).toContain("isolation unavailable");
  expect(result.code).toBe(1);
  expect(result.output).not.toContain("private-");
  expect(fake.keyring).not.toHaveBeenCalled();
  expect(fake.dial).not.toHaveBeenCalled();
  expect(fake.https).not.toHaveBeenCalled();
  expect(existsSync(proofRoot())).toBe(false);
});

test.each(["127.0.0.1", "169.254.169.254", "10.1.2.3", "wrong port", "error"])(
  "relay failure %s never releases the bearer and consumes the slot",
  async (target) => {
    account();
    fake.dial.mockImplementationOnce(() => {
      const peer = Object.assign(new EventEmitter(), {
        remoteAddress: target === "wrong port" ? "1.1.1.1" : target,
        remotePort: target === "wrong port" ? 8080 : 443,
        destroy: vi.fn(),
      });
      queueMicrotask(() => peer.emit(target === "error" ? "error" : "connect"));
      return peer;
    });
    expect((await run()).code).toBe(1);
    expect(fake.close).toHaveBeenCalledOnce();
    expect(JSON.parse(String(row().evidence))).toMatchObject({
      outcome: "UNCERTAIN",
      dispatchAttempted: false,
    });
    expect((await run()).code).toBe(1);
    expect(fake.dial).toHaveBeenCalledOnce();
    expect(fake.https).not.toHaveBeenCalled();
  },
);

test("one authorized request uses only the sealed access credential; reservation precedes dispatch", async () => {
  account();
  const path = join(fake.home, ".rem-chatgpt/controller.sqlite");
  const before = readFileSync(path);
  let prior: ReturnType<typeof row> | undefined;
  onSend = () => {
    prior = row();
  };
  const result = await run(args, true, {
    OPENAI_API_KEY: "private-paid",
    OPENAI_BASE_URL: "https://other.invalid",
  });
  expect(prior).toMatchObject({
    status: "uncertain",
    reserved_requests: 1,
    evidence: null,
  });
  expect(JSON.parse(String(prior?.authorization))).toMatchObject({
    account: 1,
    mode: "SUPERVISED",
    model: proofModel,
    reservedRequests: 1,
    retries: 0,
    additionalUsdAuthorized: 0,
    billing: "INCLUDED_ALLOWANCE_ONLY",
    fallback: false,
  });
  expect(result.code).toBe(0);
  expect(fake.keyring.mock.calls.map(([, options]) => options[0])).toEqual([
    "lookup",
  ]);
  expect(fake.dial).toHaveBeenCalledTimes(1);
  expect(fake.dial.mock.calls[0]![0]).toMatchObject({
    host: "api.openai.com",
    port: 443,
    family: 4,
    autoSelectFamily: false,
  });
  const blocked = fake.dial.mock.calls[0]![0].blockList;
  for (const ip of [
    "127.0.0.1",
    "10.0.0.1",
    "169.254.169.254",
    "192.168.1.1",
    "172.17.0.1",
    "224.0.0.1",
  ])
    expect(blocked.check(ip)).toBe(true);
  expect(fake.https.mock.calls[0]![0]).toMatchObject({
    hostname: "api.openai.com",
    path: "/v1/responses",
    port: 443,
    method: "POST",
    servername: "api.openai.com",
    createConnection: expect.any(Function),
    minVersion: "TLSv1.2",
    rejectUnauthorized: true,
    headers: { Authorization: "Bearer private-access" },
  });
  expect(JSON.parse(sent)).toEqual({
    model: "gpt-6.2-sol",
    store: false,
    stream: true,
    input: [
      {
        role: "user",
        content: expect.stringContaining("Synthetic regression"),
      },
    ],
  });
  expect(sent).not.toContain("private-");
  const saved = row();
  expect(saved.status).toBe("passed");
  expect(JSON.parse(String(saved.evidence))).toMatchObject({
    outcome: "PASSED",
    httpStatus: 200,
    dispatchAttempted: true,
    usage: null,
    additionalUsdAuthorized: 0,
    billingVerifiedByProvider: false,
    retries: 0,
    fallback: false,
    publication: "BLOCKED",
  });
  for (const value of [
    key,
    "private-",
    "OFF_BY_ONE",
    "Synthetic regression",
    "oaiapp_",
  ])
    expect(result.output + JSON.stringify(saved)).not.toContain(value);
  expect((await run()).code).toBe(1);
  expect(fake.https).toHaveBeenCalledTimes(1);
  expect(row()).toEqual(saved);
  expect(fake.keyring).toHaveBeenCalledTimes(1);
  expect(readFileSync(path).equals(before)).toBe(true);
});

const failure = (code: string) =>
  event("response.failed", {
    response: { error: { code, message: "private-detail" } },
  });
test.each([
  [401, '{"detail":"private-detail"}', "DENIED"],
  [403, '{"error":{"code":"chatpass_v2_scope_not_authorized"}}', "DENIED"],
  [
    429,
    '{"error":{"code":"subscription_sharing_usage_limit_exceeded"}}',
    "ALLOWANCE_EXHAUSTED",
  ],
  [429, "private-detail", "RATE_LIMITED"],
  [503, "private-detail", "UNCERTAIN"],
  [307, "private-detail", "UNCERTAIN"],
  [400, '{"error":{"code":"model_not_found"}}', "UNSUPPORTED"],
  [
    200,
    delta("OFF_BY_ONE") + failure("subscription_sharing_usage_limit_exceeded"),
    "ALLOWANCE_EXHAUSTED",
  ],
  [200, failure("subscription_sharing_usage_unavailable"), "USAGE_UNAVAILABLE"],
  [200, event("response.incomplete"), "INCOMPLETE"],
  [200, event("error", { code: "private-detail" }), "FAILED"],
  [200, delta("OFF_BY_ONE"), "UNCERTAIN"],
  [
    200,
    delta("OFF_BY_ONE") + complete() + failure("private-detail"),
    "UNCERTAIN",
  ],
  [
    200,
    delta("OFF_BY_ONE") + complete("OFF_BY_ONE", { model: "different" }),
    "UNCERTAIN",
  ],
  [200, delta("NO_REGRESSION") + complete("NO_REGRESSION"), "ANSWER_MISMATCH"],
  [
    200,
    event("response.output_item.added", { item: { type: "function_call" } }) +
      success,
    "UNCERTAIN",
  ],
  [200, "data: private-detail\n\n", "UNCERTAIN"],
  [200, delta("x".repeat(33)), "OUTPUT_LIMIT"],
  [200, delta("🌕".repeat(9)), "OUTPUT_LIMIT"],
  [
    200,
    event("response.created", { response: { id: "private-id" } }) +
      delta("OFF_BY_ONE") +
      complete(undefined, { id: "another" }),
    "UNCERTAIN",
  ],
  [
    200,
    event("response.output_text.delta", {
      item_id: "private-id",
      delta: "OFF_BY_ONE",
    }) + complete(),
    "UNCERTAIN",
  ],
  [
    200,
    event("response.content_part.added", { part: { type: "refusal" } }) +
      success,
    "UNCERTAIN",
  ],
  [
    200,
    event("response.output_text.done", { text: "" }) + success,
    "UNCERTAIN",
  ],
  [
    200,
    delta("OFF_BY_ONE") + complete(undefined, { store: true }),
    "UNCERTAIN",
  ],
  [
    200,
    delta("OFF_BY_ONE") +
      complete(undefined, { tools: [{ type: "web_search" }] }),
    "UNCERTAIN",
  ],
  [200, delta("OFF_BY_ONE") + complete("other"), "UNCERTAIN"],
  [200, success + "data: private-detail", "UNCERTAIN"],
  [200, "event: error\n" + success, "UNCERTAIN"],
  [200, success + success, "UNCERTAIN"],
  [200, "x".repeat(65537), "OUTPUT_LIMIT"],
] as const)(
  "HTTP %i proof failure %# is sanitized and never replayed",
  async (status, body, outcome) => {
    account();
    reply(status, body);
    const result = await run();
    expect(result.code).toBe(1);
    expect(result.output).toContain(outcome);
    const saved = row();
    expect(JSON.parse(String(saved.evidence))).toMatchObject({
      outcome,
      httpStatus: status,
    });
    expect(result.output + JSON.stringify(saved)).not.toContain("private-");
    expect((await run()).code).toBe(1);
    expect(fake.https).toHaveBeenCalledTimes(1);
    expect(row()).toEqual(saved);
  },
);

const usage = {
  input_tokens: 48,
  output_tokens: 7,
  total_tokens: 55,
  details: "private-counts",
};

test("a consistent stream records only aggregate usage, not response IDs or billing claims", async () => {
  account();
  const text = "OFF_BY_ONE";
  const part = { type: "output_text", text };
  const item = {
    id: "private-item",
    type: "message",
    status: "completed",
    role: "assistant",
    content: [part],
  };
  const response = {
    id: "private-response",
    model: proofModel,
    store: false,
    tools: [],
  };
  // The first ten-byte chunk ends inside the UTF-8 comment.
  reply(
    200,
    ":1234567🌕\n\n" +
      event("response.created", { response }) +
      event("response.in_progress", { response }) +
      event("response.output_item.added", { item: { type: "reasoning" } }) +
      event("response.output_item.added", {
        item: { id: item.id, type: item.type },
      }) +
      event("response.content_part.added", {
        item_id: item.id,
        part: { ...part, text: "" },
      }) +
      event("response.output_text.delta", { item_id: item.id, delta: text }) +
      event("response.output_text.done", { item_id: item.id, text }) +
      event("response.content_part.done", { item_id: item.id, part }) +
      event("response.output_item.done", { item }) +
      complete(text, { ...response, output: [item], usage }),
  );
  const result = await run();
  expect(result.code).toBe(0);
  const saved = row();
  expect(JSON.parse(String(saved.evidence))).toMatchObject({
    usage: { input: 48, output: 7, total: 55 },
    billingVerifiedByProvider: false,
  });
  expect(result.output + JSON.stringify(saved)).not.toContain("private-");
});

test.each([
  { input_tokens: -1, total_tokens: 6 },
  { input_tokens: "48" },
  { output_tokens: 7.1 },
  { total_tokens: 54 },
  { total_tokens: undefined },
  { input_tokens: 2 ** 54, total_tokens: 2 ** 54 },
])(
  "malformed usage %# cannot produce successful accounting",
  async (change) => {
    account();
    reply(
      200,
      delta("OFF_BY_ONE") +
        complete(undefined, { usage: { ...usage, ...change } }),
    );
    const result = await run();
    expect(result.code).toBe(1);
    expect(JSON.parse(String(row().evidence))).toMatchObject({
      outcome: "UNCERTAIN",
      usage: null,
    });
    expect(result.output).not.toContain("private-");
  },
);

test.each(["response.incomplete", "response.failed"])(
  "%s preserves reported token counts without approving the proof",
  async (type) => {
    account();
    reply(
      200,
      event(type, { response: { usage, error: { code: "private-error" } } }),
    );
    const result = await run();
    expect(result.code).toBe(1);
    expect(JSON.parse(String(row().evidence))).toMatchObject({
      status: "stopped",
      usage: { input: 48, output: 7, total: 55 },
    });
    expect(result.output).not.toContain("private-");
  },
);

test.each(["mime", "utf8"])(
  "invalid %s blocks an otherwise valid stream",
  async (mode) => {
    account();
    if (mode === "mime") reply(200, success, true, "application/json");
    else reply(200, Buffer.concat([Buffer.from(success), Buffer.from([0xe2])]));
    expect((await run()).code).toBe(1);
    expect(row().status).toBe("uncertain");
  },
);

test("a truncated HTTP response cannot pass even with completed event", async () => {
  account();
  reply(200, success, false);
  expect((await run()).code).toBe(1);
  expect(row().status).toBe("uncertain");
});

test.each(["timeout", "socket"])(
  "%s after dispatch remains uncertain beyond the original deadline",
  async (mode) => {
    account();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    fake.https.mockImplementation(() => {
      const req = Object.assign(new EventEmitter(), {
        end() {
          if (mode === "timeout") vi.advanceTimersByTime(60000);
          else req.emit("error", new Error("private-detail"));
        },
      });
      return req;
    });
    const result = await run();
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      mode === "timeout" ? "TIMEOUT" : "UNCERTAIN",
    );
    expect(result.output).not.toContain("private-detail");
    expect(fake.https.mock.calls[0]![0].signal.aborted).toBe(true);
    expect(row().status).toBe("uncertain");
    vi.advanceTimersByTime(60001);
    expect((await run()).code).toBe(1);
    expect(fake.https).toHaveBeenCalledTimes(1);
  },
);

test.each([
  "sk-private-paid",
  "private-refresh",
  "private-id",
  "bad\r\nheader",
])("invalid sealed bearer %# cannot dispatch", async (access) => {
  account(requiredScope, 3600000, access);
  const result = await run();
  expect(result.code).toBe(1);
  expect(result.output).not.toContain("private-");
  expect(fake.https).not.toHaveBeenCalled();
  expect(existsSync(proofRoot())).toBe(false);
});

test("a grant claimed during keyring lookup cannot be used or renewed", async () => {
  account();
  fake.keyring.mockImplementationOnce(() => {
    const store = authStore();
    try {
      store.claim(store.select(1));
    } finally {
      store.close();
    }
    return { status: 0, stdout: key };
  });
  expect((await run()).code).toBe(1);
  expect((await run()).code).toBe(1);
  expect(fake.keyring).toHaveBeenCalledTimes(1);
  expect(fake.https).not.toHaveBeenCalled();
  expect(existsSync(proofRoot())).toBe(false);
});

test("a slow keyring consumes the original deadline without dispatch", async () => {
  account();
  vi.useFakeTimers({ toFake: ["Date"] });
  fake.keyring.mockImplementationOnce(() => {
    vi.setSystemTime(Date.now() + 60001);
    return { status: 0, stdout: key };
  });
  expect((await run()).code).toBe(1);
  expect(fake.https).not.toHaveBeenCalled();
  expect(JSON.parse(String(row().evidence))).toMatchObject({
    outcome: "TIMEOUT",
    dispatchAttempted: false,
    httpStatus: null,
  });
});

test.each(["empty", "link"])(
  "a prior %s proof directory stops before credential lookup",
  async (mode) => {
    account();
    if (mode === "empty") mkdirSync(proofRoot(), { mode: 0o700 });
    else symlinkSync(fake.home, proofRoot());
    expect((await run()).code).toBe(1);
    expect(fake.keyring).not.toHaveBeenCalled();
    expect(fake.https).not.toHaveBeenCalled();
    expect(existsSync(join(proofRoot(), "controller.sqlite"))).toBe(false);
  },
);

test("a modified reservation cannot record success or authorize another dispatch", async () => {
  account();
  onSend = () => {
    const db = openState(proofRoot());
    try {
      db.exec("UPDATE subscription_proof SET authorization='{}'");
    } finally {
      db.close();
    }
  };
  expect((await run()).code).toBe(1);
  expect(row()).toMatchObject({
    status: "uncertain",
    evidence: null,
    authorization: "{}",
  });
  expect((await run()).code).toBe(1);
  expect(fake.https).toHaveBeenCalledTimes(1);
});

test("SIGKILL after the commit preserves the supervised policy and prevents replay", async () => {
  account();
  const { spawnSync } =
    await vi.importActual<typeof import("node:child_process")>(
      "node:child_process",
    );
  const child = spawnSync(process.execPath, ["--input-type=module", "-"], {
    cwd: fake.home,
    env: { HOME: fake.home, PATH: "/usr/bin:/bin" },
    encoding: "utf8",
    timeout: 5000,
    input: `
      import os from "node:os";
      import { syncBuiltinESMExports } from "node:module";
      os.userInfo = () => ({homedir:process.cwd()});
      syncBuiltinESMExports();
      const { reserveSupervisedProof } = await import("${new URL("../src/subscription.ts", import.meta.url).href}");
      reserveSupervisedProof();
      process.kill(process.pid, "SIGKILL");
    `,
  });
  expect(child.error).toBeUndefined();
  expect(child.signal, child.stderr).toBe("SIGKILL");
  const pending = row();
  expect(pending).toMatchObject({
    reserved_requests: 1,
    status: "uncertain",
    evidence: null,
  });
  expect(JSON.parse(String(pending.authorization))).toMatchObject({
    reservedRequests: 1,
    retries: 0,
    additionalUsdAuthorized: 0,
    fallback: false,
  });
  expect((await run()).code).toBe(1);
  expect(fake.keyring).not.toHaveBeenCalled();
  expect(fake.https).not.toHaveBeenCalled();
  expect(row()).toEqual(pending);
});

test("a competing or restarted process cannot reclaim an interrupted supervised slot", async () => {
  account();
  const pending = reserveSupervisedProof();
  try {
    expect(() => reserveSupervisedProof()).toThrow("uncertain");
  } finally {
    pending.close();
  }
  expect((await run()).code).toBe(1);
  expect(fake.https).not.toHaveBeenCalled();
  expect(row()).toMatchObject({
    reserved_requests: 1,
    status: "uncertain",
    evidence: null,
  });
});
