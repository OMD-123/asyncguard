import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nemotron, NEMOTRON } from "../src/agent/nemotron.ts";
import { chooseProvider } from "../src/agent/provider.ts";
import { checkFixInput, propose } from "../src/server/fix.ts";
import { app, types } from "./repository.ts";

vi.setConfig({ testTimeout: 60_000 });

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

interface Seen {
  sign?: string;
  body: { [key: string]: any };
}

/** A stand-in for NVIDIA on this computer, so nothing is sent out or billed. */
async function stand(...replies: (number | object[])[]) {
  const seen: Seen[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      seen.push({ sign: request.headers.authorization, body: JSON.parse(body) });
      const reply = replies.shift() ?? 500;
      if (typeof reply === "number") return response.writeHead(reply).end("no");
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(reply.map((part) => `data: ${JSON.stringify(part)}\n\n`).join("") + "data: [DONE]\n\n");
    });
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { seen, ask: nemotron("test-key", { address, pause: 0 }) };
}

const delta = (part: object, finish_reason: string | null = null) => ({ choices: [{ delta: part, finish_reason }] });

/** A tool call the way it arrives: the name first, then the arguments in pieces. */
const call = (id: string, name: string, input: unknown) => {
  const json = JSON.stringify(input);
  const half = Math.floor(json.length / 2);
  return [
    delta({ reasoning_content: "Thinking it over." }),
    delta({ tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: json.slice(0, half) } }] }),
    delta({ tool_calls: [{ index: 0, function: { arguments: json.slice(half) } }] }),
    delta({}, "tool_calls"),
    { choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } },
  ];
};

/** `amount` was renamed, so jobs that are already queued would break. */
const worker = (value: string) => `import { Worker, type Job } from "bullmq";
import type { OrderJob } from "./types";

new Worker("orders", async (job: Job<OrderJob>) => {
  console.log(job.data.orderId, ${value});
});
`;
const before = { ...app, "src/worker.ts": worker("job.data.amount") };
const after = {
  ...app,
  "src/types.ts": types("amountInPaise: number;"),
  "src/worker.ts": worker("job.data.amountInPaise"),
};
const fix = {
  explanation: "Reads both fields.",
  edits: [
    {
      file: "src/types.ts",
      old_text: "  amountInPaise: number;",
      new_text: "  amount: number;\n  amountInPaise?: number;",
    },
    { file: "src/worker.ts", old_text: "job.data.amountInPaise", new_text: "job.data.amountInPaise ?? job.data.amount * 100" },
  ],
};

describe("Nemotron", () => {
  it("reads a file, then proposes a fix that passes every check", async () => {
    const { seen, ask } = await stand(call("a", "read_file", { path: "src/api.ts" }), call("b", "try_fix", fix));
    const log: string[] = [];
    // Windows line endings, as files from GitHub can have.
    const windows = Object.fromEntries(Object.entries(after).map(([n, t]) => [n, t.replaceAll("\n", "\r\n")]));
    const result = await propose({ before, after: windows }, ask, NEMOTRON, (line) => log.push(line));

    expect(result).toMatchObject({ ok: true, tries: 1, explanation: "Reads both fields." });
    expect(result.ok && Object.keys(result.files)).toEqual(["src/types.ts", "src/worker.ts"]);
    expect(log[0]).toMatch(/^Sending these files to NVIDIA: /);
    expect(log).toContain("Nemotron read src/api.ts");

    const [first, second] = seen;
    expect(first!.sign).toBe("Bearer test-key");
    expect(first!.body).toMatchObject({
      model: "nvidia/nemotron-3.5-super-vl-120b-a12b",
      stream: true,
      chat_template_kwargs: { enable_thinking: true, force_nonempty_content: true },
    });
    expect(first!.body.messages.map((m: { role: string }) => m.role)).toEqual(["system", "user"]);
    expect(first!.body.tools.map((t: any) => t.function.name)).toEqual(["read_file", "try_fix"]);
    expect(second!.body.messages.slice(2)).toEqual([
      {
        role: "assistant",
        content: "",
        reasoning_content: "Thinking it over.",
        tool_calls: [
          { id: "a", type: "function", function: { name: "read_file", arguments: '{"path":"src/api.ts"}' } },
        ],
      },
      { role: "tool", tool_call_id: "a", content: expect.stringContaining('new Queue<OrderJob>("orders")') },
    ]);
  });

  it("stops without a fix when the answer is cut off", async () => {
    const { ask } = await stand([delta({ content: "I will" }, "length")]);
    const result = await propose({ before, after }, ask, NEMOTRON, () => {});

    expect(result).toMatchObject({ ok: false, reason: "Nemotron's answer was cut off before it finished." });
  });

  it("does not ask the model when nothing is broken", async () => {
    const { seen, ask } = await stand();
    expect(await propose({ before, after: before }, ask, NEMOTRON, () => {})).toMatchObject({ ok: false, tries: 0 });
    expect(seen).toHaveLength(0);
  });

  it("asks again when the server is busy, and gives up at once on a refused key", async () => {
    const request = { model: "", max_tokens: 1, messages: [{ role: "user" as const, content: "hi" }] };
    const busy = await stand(503, [delta({ content: "hello" }, "stop")]);
    expect(await busy.ask(request)).toMatchObject({ stop_reason: "end_turn", content: [{ type: "text", text: "hello" }] });
    expect(busy.seen).toHaveLength(2);

    const refused = await stand(401);
    await expect(refused.ask(request)).rejects.toThrow("NVIDIA did not accept the key.");
    expect(refused.seen).toHaveLength(1);
  });

  it("is chosen when its key is the one that is set", () => {
    expect(chooseProvider({ NVIDIA_API_KEY: "n" })).toBe("nemotron");
    expect(chooseProvider({ NVIDIA_API_KEY: "n", ANTHROPIC_API_KEY: "a" })).toBe("claude");
    expect(chooseProvider({})).toBe("claude");
    expect(chooseProvider({ ANTHROPIC_API_KEY: "a" }, "nemotron")).toBe("nemotron");
    expect(() => chooseProvider({}, "other")).toThrow();
  });
});

describe("the files a fix may be asked for", () => {
  it("takes TypeScript files inside the project and nothing else", () => {
    expect(checkFixInput({ before, after })).toEqual({ before, after });
    for (const name of ["../secret.ts", "/etc/x.ts", "C:/x.ts", "package.json", "node_modules/a/index.ts"]) {
      expect(() => checkFixInput({ before, after: { [name]: "x" } }), name).toThrow();
    }
    expect(() => checkFixInput({ before, after: {} })).toThrow();
    expect(() => checkFixInput({ before, after: { "a.ts": "x".repeat(400_000) } })).toThrow(/too large/);
    expect(() => checkFixInput({ before })).toThrow();
  });
});
