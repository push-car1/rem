import { proofModel, checkedUsage, type ProofOutcome } from "./subscription.ts";

// Map documented machine codes only. Never persist/echo provider strings.
function failure(code: unknown, fallback: ProofOutcome): ProofOutcome {
  switch (code) {
    case "subscription_sharing_usage_limit_exceeded":
      return "ALLOWANCE_EXHAUSTED";
    case "subscription_sharing_usage_unavailable":
      return "USAGE_UNAVAILABLE";
    case "subscription_sharing_unsupported_capability":
    case "subscription_sharing_route_not_supported":
    case "model_not_found":
      return "UNSUPPORTED";
    case "subscription_sharing_user_not_eligible":
    case "subscription_sharing_invalid_user":
    case "chatpass_v2_scope_not_authorized":
    case "chatpass_v2_invalid_authorization_context":
      return "DENIED";
    default:
      return fallback;
  }
}

export function admission(status: number, text: string): ProofOutcome {
  let fallback: ProofOutcome = "UNCERTAIN";
  if (status === 401 || status === 403) fallback = "DENIED";
  if (status === 429) fallback = "RATE_LIMITED";
  try {
    return failure(JSON.parse(text)?.error?.code, fallback);
  } catch {
    return fallback;
  }
}

type Fields = Record<string, unknown>;
function fields(value: unknown): Fields {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid stream");
  return value as Fields;
}
function itemType(item: unknown) {
  const { type } = fields(item);
  if (type !== "message" && type !== "reasoning")
    throw new Error("Unexpected output item");
  return type;
}
// Only the aggregate counters are evidence. Missing usage is unknown, not zero.
function tokenUsage(value: unknown) {
  if (value == null) return null;
  const {
    input_tokens: input,
    output_tokens: output,
    total_tokens: total,
  } = fields(value);
  return checkedUsage(input, output, total);
}

function checkMessage(message: Fields, text: string) {
  const { role, content, status } = message;
  if (
    role !== "assistant" ||
    status !== "completed" ||
    !Array.isArray(content) ||
    content.length !== 1
  )
    throw new Error("Invalid assistant output");
  const answer = fields(content[0]);
  if (answer.type !== "output_text" || answer.text !== text)
    throw new Error("Inconsistent answer");
}

function completed(
  response: Fields,
  text: string,
  messageId: unknown,
  reasoningIds: ReadonlySet<string>,
): ProofOutcome {
  if (
    response.status !== "completed" ||
    response.error != null ||
    response.incomplete_details != null ||
    response.model !== proofModel ||
    response.store !== false ||
    !Array.isArray(response.output)
  )
    return "UNCERTAIN";
  const pendingIds = new Set(reasoningIds);
  const messages = response.output.filter((item) => {
    if (itemType(item) === "message") return true;
    const { id } = fields(item);
    if (typeof id === "string") pendingIds.delete(id);
    return false;
  });
  if (pendingIds.size) throw new Error("Missing reasoning item");
  if (messages.length !== 1) return "UNCERTAIN";
  const message = fields(messages[0]);
  if (messageId !== undefined && message.id !== messageId) return "UNCERTAIN";
  if (typeof message.id === "string" && reasoningIds.has(message.id))
    throw new Error("Conflicting output identities");
  checkMessage(message, text);
  return text === "OFF_BY_ONE" ? "PASSED" : "ANSWER_MISMATCH";
}

function parse(block: string) {
  const data: string[] = [];
  let name: string | undefined;
  for (const line of block.split("\n")) {
    // These SSE fields govern reconnection only. Never resume or retry.
    if (!line || /^(?:id|retry)(?:$|:)/.test(line)) continue;
    if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
    else if (line.startsWith("event:") && name === undefined)
      name = line.slice(6).trim();
    else if (!line.startsWith(":")) throw new Error("Unexpected SSE field");
  }
  if (!data.length && !name) return;
  const value = data.join("\n");
  if (value === "[DONE]" && name === undefined) return { type: "[DONE]" };
  const event = fields(JSON.parse(value));
  if (name !== undefined && name !== event.type)
    throw new Error("Conflicting event");
  return event;
}

// HTTP can split a UTF-8 sequence, an SSE line, or an event at any byte.
// Require both an unambiguous terminal event and a complete HTTP message.
export function proofStream() {
  let pending = "";
  let afterCR = false;
  let text = "";
  const reasoningIds = new Set<string>();
  let terminal: ProofOutcome | undefined;
  let done = false;
  let textDone = false;
  let usage: ReturnType<typeof tokenUsage> = null;
  let responseId: string | undefined;
  let messageId: string | undefined;
  function bind(previous: string | undefined, id: unknown) {
    if (id === undefined) return previous;
    if (
      typeof id !== "string" ||
      !id ||
      (previous !== undefined && id !== previous)
    )
      throw new Error("Mixed stream identities");
    return id;
  }
  function checkResponse(raw: unknown) {
    const response = fields(raw);
    responseId = bind(responseId, response.id);
    if (
      (response.model !== undefined && response.model !== proofModel) ||
      (response.store !== undefined && response.store !== false) ||
      (response.tools !== undefined &&
        (!Array.isArray(response.tools) || response.tools.length))
    )
      throw new Error("Unexpected response settings");
    return response;
  }
  // Reasoning is separate from the assistant's answer. Check the item and
  // payload shape, but never retain the contents or use them as answer text.
  function reasoning(event: Fields, valid: boolean) {
    if (
      !valid ||
      typeof event.item_id !== "string" ||
      !reasoningIds.has(event.item_id)
    )
      throw new Error("Unexpected reasoning event");
  }
  function outputItem(event: Fields) {
    const item = fields(event.item);
    const id = bind(bind(undefined, event.item_id), item.id);
    if (itemType(item) === "reasoning") {
      if (id) reasoningIds.add(id);
      return;
    }
    messageId = bind(messageId, id);
    if (event.type === "response.output_item.done") checkMessage(item, text);
  }
  function output(event: Fields) {
    messageId = bind(messageId, event.item_id);
    switch (event.type) {
      case "response.content_part.added":
      case "response.content_part.done": {
        const part = fields(event.part);
        if (
          part.type !== "output_text" ||
          (event.type === "response.content_part.done" && part.text !== text)
        )
          throw new Error("Unexpected content");
        return;
      }
      case "response.output_text.delta":
        if (textDone || typeof event.delta !== "string")
          throw new Error("Invalid delta");
        text += event.delta;
        if (Buffer.byteLength(text) > 32) return "OUTPUT_LIMIT";
        return;
      case "response.output_text.done":
        if (textDone || event.text !== text)
          throw new Error("Inconsistent text");
        textDone = true;
        return;
      default:
        throw new Error("Unexpected event");
    }
  }
  function consume(event: Fields) {
    if (done) throw new Error("Event after end");
    if (event.type === "[DONE]" && terminal) {
      done = true;
      return;
    }
    if (terminal) throw new Error("Multiple outcomes");
    switch (event.type) {
      case "response.created":
      case "response.queued":
      case "response.in_progress":
        checkResponse(event.response);
        return;
      case "response.output_item.added":
      case "response.output_item.done":
        return outputItem(event);
      case "response.reasoning_summary_part.added":
      case "response.reasoning_summary_part.done": {
        const part = fields(event.part);
        return reasoning(
          event,
          part.type === "summary_text" && typeof part.text === "string",
        );
      }
      case "response.reasoning_summary_text.delta":
      case "response.reasoning_text.delta":
        return reasoning(event, typeof event.delta === "string");
      case "response.reasoning_summary_text.done":
      case "response.reasoning_text.done":
        return reasoning(event, typeof event.text === "string");
      case "response.completed": {
        const response = checkResponse(event.response);
        if (response.id !== responseId)
          throw new Error("Missing response identity");
        terminal = completed(response, text, messageId, reasoningIds);
        usage = tokenUsage(response.usage);
        return;
      }
      case "response.incomplete":
        terminal = "INCOMPLETE";
        if (event.response) usage = tokenUsage(fields(event.response).usage);
        return;
      case "response.failed": {
        const response = fields(event.response);
        terminal = failure(fields(response.error).code, "FAILED");
        usage = tokenUsage(response.usage);
        return;
      }
      case "error":
        terminal = failure(event.code, "FAILED");
        return;
      default:
        return output(event);
    }
  }
  return {
    push(chunk: string) {
      // SSE accepts CR, LF and CRLF. A split CRLF is still one newline,
      // even when the UTF-8 decoder emits empty chunks in between.
      if (!chunk) return;
      if (afterCR && chunk.startsWith("\n")) chunk = chunk.slice(1);
      afterCR = chunk.endsWith("\r");
      const blocks = (pending + chunk.replace(/\r\n?/g, "\n")).split("\n\n");
      pending = blocks.pop()!;
      for (const block of blocks) {
        if (!block) continue;
        const event = parse(block);
        if (event && consume(event)) return "OUTPUT_LIMIT";
      }
    },
    finish() {
      if (pending.trim() || !terminal)
        return { outcome: "UNCERTAIN" as const, usage: null };
      return { outcome: terminal, usage };
    },
  };
}
