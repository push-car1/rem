import { EventEmitter } from "node:events";
import { Readable, duplexPair } from "node:stream";
import { expect, test, vi } from "vitest";
import { client } from "../src/subscription-client.ts";
import { proofModel, subscriptionPolicy } from "../src/subscription.ts";

// Exercise the HTTP 200 decoder and parser without the supervisor, account
// store, proof ledger, DNS or a network socket. Never replay a real response.
const request = vi.hoisted(() => vi.fn());
vi.mock("node:https", () => ({ request }));
async function receive(wire: string, complete = true, fragment = false) {
  request.mockImplementationOnce((_, callback) =>
    Object.assign(new EventEmitter(), {
      end() {
        const bytes = Buffer.from(wire);
        const chunks = fragment
          ? Array.from(bytes, (byte) => Buffer.from([byte]))
          : [bytes];
        callback(
          Object.assign(Readable.from(chunks), {
            statusCode: 200,
            headers: { "content-type": "text/event-stream; charset=utf-8" },
            complete,
          }),
        );
      },
    }),
  );
  const [local, remote] = duplexPair();
  try {
    return await client(local, "offline-fixture", () => 3000);
  } finally {
    remote.destroy();
    local.destroy();
  }
}

const text = "OFF_BY_ONE";
const response = {
  id: "resp_fixture",
  model: proofModel,
  store: false,
  tools: [],
};
const message = {
  id: "msg_fixture",
  type: "message",
  role: "assistant",
  status: "completed",
  content: [{ type: "output_text", text }],
};
const usage = {
  input_tokens: 32,
  output_tokens: 17,
  total_tokens: 49,
  output_tokens_details: { reasoning_tokens: 12 },
};
const passed = {
  outcome: "PASSED",
  httpStatus: 200,
  dispatchAttempted: true,
  usage: { input: 32, output: 17, total: 49 },
};
const uncertain = { ...passed, outcome: "UNCERTAIN", usage: null };
function event(type: string, fields = {}) {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
}
const delta = event("response.output_text.delta", {
  item_id: message.id,
  delta: text,
});
function completed(change = {}) {
  return event("response.completed", {
    response: {
      ...response,
      status: "completed",
      output: [message],
      usage,
      ...change,
    },
  });
}
const success = delta + completed();

test.each(["\n", "\r\n", "\r"])(
  "SSE metadata and multiline data survive byte splits, line ending %#",
  async (ending) => {
    const wire =
      ": keep-alive 🌕\n\nretry: 9999\n\nid: 17\n" +
      success.replace('{"type":', '{\ndata: "type":') +
      "data: [DONE]\n\n";
    expect(await receive(wire.replaceAll("\n", ending), true, true)).toEqual(
      passed,
    );
  },
);

test("extra blank lines do not conceal incomplete or failed terminal events", async () => {
  const wire = ": keepalive\n\n\n";
  const incomplete = event("response.incomplete", {
    response: { status: "incomplete", usage },
  });
  expect(await receive(wire + incomplete)).toEqual({
    ...passed,
    outcome: "INCOMPLETE",
  });
  const failure = event("response.failed", {
    response: {
      error: { code: "subscription_sharing_usage_limit_exceeded" },
      usage,
    },
  });
  expect(await receive("\n" + failure)).toEqual({
    ...passed,
    outcome: "ALLOWANCE_EXHAUSTED",
  });
});

test("a queued response is not a terminal event and cannot supply the answer", async () => {
  const queued = event("response.queued", {
    response: { ...response, status: "queued" },
  });
  expect(await receive(queued)).toEqual(uncertain);
  expect(await receive(queued + success)).toEqual(passed);
});

const reasoning = { type: "reasoning", id: "rs_fixture" };
const prefix = event("response.output_item.added", { item: reasoning });
const summary = event("response.reasoning_summary_text.delta", {
  item_id: reasoning.id,
  delta: "private summary",
});
const end =
  event("response.output_item.done", { item: reasoning }) +
  delta +
  completed({ output: [reasoning, message] });
test("reasoning summary events use a different item ID and never become answer text or evidence", async () => {
  const part = { type: "summary_text", text: "private summary" };
  const id = { item_id: reasoning.id, summary_index: 0 };
  const wire =
    prefix +
    event("response.reasoning_summary_part.added", {
      ...id,
      part: { ...part, text: "" },
    }) +
    summary +
    event("response.reasoning_summary_text.done", { ...id, text: part.text }) +
    event("response.reasoning_summary_part.done", { ...id, part }) +
    end;
  expect(await receive(wire)).toEqual(passed);
});

test("reasoning text is not subject to the answer cap, but cannot complete a proof", async () => {
  const value = "synthetic".repeat(10);
  const wire =
    prefix +
    event("response.reasoning_text.delta", {
      item_id: reasoning.id,
      delta: value,
    }) +
    event("response.reasoning_text.done", {
      item_id: reasoning.id,
      text: value,
    });
  expect(await receive(wire + end)).toEqual(passed);
  expect(await receive(wire + completed())).toEqual(uncertain);
});

test.each([
  "data: [DONE]\n\n",
  delta,
  success.slice(0, -1),
  success + completed(),
  success + summary,
  prefix + summary + success,
  prefix +
    event("response.reasoning_summary_text.delta", {
      item_id: message.id,
      delta: text,
    }) +
    end,
  prefix +
    event("response.reasoning_summary_text.delta", {
      item_id: reasoning.id,
      delta: 1,
    }) +
    end,
  prefix + event("response.reasoning_unknown", { item_id: reasoning.id }) + end,
  prefix +
    event("response.reasoning_summary_part.done", {
      item_id: reasoning.id,
      part: { type: "output_text", text },
    }) +
    end,
  prefix +
    event("response.output_text.delta", {
      item_id: reasoning.id,
      delta: text,
    }) +
    completed({ output: [reasoning, { ...message, id: reasoning.id }] }),
  "event: error\n" + success,
  success + "data: [DONE]\n\n" + delta,
  prefix +
    event("response.function_call_arguments.delta", { delta: "{}" }) +
    end,
  event("response.queued", { response: { ...response, id: "other" } }) +
    success,
  delta + completed({ model: "other" }),
  delta + completed({ store: true }),
  delta + completed({ usage: { ...usage, total_tokens: 1 } }),
  delta + completed({ output: [message, { type: "function_call" }] }),
])("ambiguous, malformed or forbidden stream %# cannot pass", async (wire) => {
  expect(await receive(wire)).toEqual(uncertain);
});

test("completion, usage and byte limits remain independent", async () => {
  expect(await receive(success, false)).toEqual(uncertain);
  expect(await receive(delta + completed({ usage: null }))).toEqual({
    ...passed,
    usage: null,
  });
  const padded =
    ":" +
    "x".repeat(
      subscriptionPolicy.maxResponseBytes - Buffer.byteLength(success) - 3,
    ) +
    "\n\n" +
    success;
  expect(await receive(padded)).toEqual(passed);
  expect(await receive(":" + padded)).toEqual({
    ...uncertain,
    outcome: "OUTPUT_LIMIT",
  });
  expect(
    await receive(
      event("response.output_text.delta", { delta: "🌕".repeat(8) }),
    ),
  ).toEqual(uncertain);
  expect(
    await receive(
      event("response.output_text.delta", { delta: "🌕".repeat(8) + "a" }),
    ),
  ).toEqual({ ...uncertain, outcome: "OUTPUT_LIMIT" });
});
