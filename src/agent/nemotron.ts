import type Anthropic from "@anthropic-ai/sdk";
import type { Ask, Request, Who } from "./agent.ts";

/**
 * NVIDIA's Nemotron behind the same `Ask` as Claude. NVIDIA speaks the chat completions format,
 * so requests and replies are translated here and the agent does not need to know which it has.
 */

/** Its steps are quick and it misses more often than Claude, so it gets more tries. */
export const NEMOTRON: Who = { name: "Nemotron", company: "NVIDIA", tries: 6 };
export const NEMOTRON_MODEL = "nvidia/nemotron-3.5-super-vl-120b-a12b";

const ADDRESS = "https://integrate.api.nvidia.com/v1";
const MAX_TOKENS = 32_000;
const TIME_LIMIT = 8 * 60_000;

/** An error whose message is safe and useful to show. */
export class ModelError extends Error {}

interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

type Message =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string; reasoning_content?: string; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export function toMessages({ system, messages }: Request): Message[] {
  const out: Message[] = typeof system === "string" ? [{ role: "system", content: system }] : [];
  for (const { role, content = [] } of messages) {
    if (typeof content === "string") {
      out.push({ role: role === "assistant" ? "assistant" : "user", content });
      continue;
    }
    if (role === "assistant") {
      const calls: ToolCall[] = [];
      let text = "";
      let reasoning = "";
      for (const block of content) {
        if (block.type === "text") text += block.text;
        else if (block.type === "thinking") reasoning += block.thinking;
        else if (block.type === "tool_use") {
          const input = typeof block.input === "string" ? block.input : JSON.stringify(block.input);
          calls.push({ id: block.id, type: "function", function: { name: block.name, arguments: input } });
        }
      }
      out.push({
        role: "assistant",
        content: text,
        ...(reasoning ? { reasoning_content: reasoning } : {}),
        ...(calls.length > 0 ? { tool_calls: calls } : {}),
      });
      continue;
    }
    for (const block of content) {
      if (block.type === "tool_result") {
        out.push({ role: "tool", tool_call_id: block.tool_use_id, content: String(block.content ?? "") });
      } else if (block.type === "text") out.push({ role: "user", content: block.text });
    }
  }
  return out;
}

const toTools = (tools: Request["tools"]) =>
  ((tools ?? []) as Anthropic.Beta.BetaTool[]).map(({ name, description, input_schema }) => ({
    type: "function",
    function: { name, description, parameters: input_schema },
  }));

interface Chunk {
  choices?: {
    delta?: {
      content?: string | null;
      reasoning_content?: string | null;
      reasoning?: string | null;
      tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[];
    };
    finish_reason?: string | null;
  }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
}

/** Puts a streamed reply back together. */
async function readReply(response: Response) {
  const calls: { id: string; name: string; json: string }[] = [];
  let text = "";
  let reasoning = "";
  let finish: string | undefined;
  const usage = { input_tokens: 0, output_tokens: 0 };

  const take = (line: string) => {
    const data = line.startsWith("data:") ? line.slice(5).trim() : "";
    if (!data || data === "[DONE]") return;
    const chunk = JSON.parse(data) as Chunk;
    if (chunk.usage) {
      usage.input_tokens = chunk.usage.prompt_tokens ?? 0;
      usage.output_tokens = chunk.usage.completion_tokens ?? 0;
    }
    const choice = chunk.choices?.[0];
    if (!choice) return;
    finish = choice.finish_reason ?? finish;
    const delta = choice.delta;
    text += delta?.content ?? "";
    reasoning += delta?.reasoning_content ?? delta?.reasoning ?? "";
    for (const part of delta?.tool_calls ?? []) {
      const call = (calls[part.index ?? 0] ??= { id: "", name: "", json: "" });
      call.id ||= part.id ?? "";
      call.name ||= part.function?.name ?? "";
      call.json += part.function?.arguments ?? "";
    }
  };

  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    buffer += done ? decoder.decode() + "\n" : decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop()!;
    lines.forEach(take);
    if (done) break;
  }
  if (!finish) throw new Error("The reply ended early.");
  return { calls: calls.filter(Boolean), text, reasoning, finish, usage };
}

function toBlocks({ calls, text, reasoning, finish, usage }: Awaited<ReturnType<typeof readReply>>) {
  const content = [
    ...(reasoning ? [{ type: "thinking", thinking: reasoning, signature: "" }] : []),
    ...(text ? [{ type: "text", text }] : []),
    ...calls.map((call, i) => {
      let input: unknown = call.json;
      try {
        input = JSON.parse(call.json || "{}");
      } catch {
        // Left as text. The agent sees that it is not a fix and says so to the model.
      }
      return { type: "tool_use", id: call.id || `call_${i}`, name: call.name, input };
    }),
  ];
  const stop_reason =
    finish === "length" ? "max_tokens" : finish === "content_filter" ? "refusal" : calls.length ? "tool_use" : "end_turn";
  return { model: NEMOTRON_MODEL, content, stop_reason, usage } as unknown as Anthropic.Beta.BetaMessage;
}

const failure = (status: number) =>
  status === 401 || status === 403
    ? "NVIDIA did not accept the key."
    : status === 402
      ? "The NVIDIA account has no credits left."
      : status === 429
        ? "NVIDIA is limiting requests. Try again in a minute."
        : `NVIDIA answered with error ${status}.`;

export function nemotron(key: string, { address = ADDRESS, pause = 3000 } = {}): Ask {
  return async (request) => {
    const body = JSON.stringify({
      model: NEMOTRON_MODEL,
      messages: toMessages(request),
      tools: toTools(request.tools),
      temperature: 0.2,
      max_tokens: MAX_TOKENS,
      stream: true,
      stream_options: { include_usage: true },
      // NVIDIA asks for both, so that reasoning and tool calls are told apart.
      chat_template_kwargs: { enable_thinking: true, force_nonempty_content: true },
    });
    for (let attempt = 1; ; attempt++) {
      let status = 0;
      try {
        const response = await fetch(`${address}/chat/completions`, {
          method: "POST",
          headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
          body,
          signal: AbortSignal.timeout(TIME_LIMIT),
        });
        if (response.ok) return toBlocks(await readReply(response));
        status = response.status;
        await response.body?.cancel();
      } catch (error) {
        if ((error as Error).name === "TimeoutError") throw new ModelError("NVIDIA took too long to answer.");
      }
      // Busy servers and dropped connections are asked again. A refused request is not.
      const again = status === 0 || status === 429 || status >= 500;
      if (!again || attempt >= 3) throw new ModelError(status ? failure(status) : "NVIDIA could not be reached.");
      await new Promise((done) => setTimeout(done, pause * attempt));
    }
  };
}
