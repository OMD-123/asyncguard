import type Anthropic from "@anthropic-ai/sdk";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyEdits, MODEL, runAgent, type Ask, type Edit, type Request, type Task } from "../src/agent/agent.ts";
import { claude } from "../src/agent/claude.ts";
import { loadKey, runFix, writeFiles } from "../src/agent/command.ts";
import { run } from "../src/scan/command.ts";
import { compareUsage } from "../src/scan/report.ts";
import { analyse } from "../src/scan/scan.ts";
import { locate, readCommit, readWorkingTree, type Snapshot } from "../src/scan/snapshot.ts";
import { app, repository, temporary, types } from "./repository.ts";

vi.setConfig({ testTimeout: 60_000 });
afterEach(() => vi.unstubAllEnvs());

const worker = (value: string) => `import { Worker, type Job } from "bullmq";
import type { OrderJob } from "./types";

new Worker("orders", async (job: Job<OrderJob>) => {
  console.log(job.data.orderId, ${value});
});
`;
const before = { ...app, "src/worker.ts": worker("job.data.amount") };
/** `amount` was renamed, so jobs that are already queued would break. */
const after = {
  "src/types.ts": types("amountInPaise: number;"),
  "src/worker.ts": worker("job.data.amountInPaise"),
};

const bothFields: Edit = {
  file: "src/types.ts",
  old_text: "  amountInPaise: number;",
  new_text: "  amount: number;\n  amountInPaise?: number;",
};
const reads = (value: string): Edit => ({ file: "src/worker.ts", old_text: "job.data.amountInPaise", new_text: value });
const good = [bothFields, reads("job.data.amountInPaise ?? job.data.amount * 100")];
const undone: Edit[] = [{ ...bothFields, new_text: "  amount: number;" }, reads("job.data.amount")];

function task(dir: string): Task {
  const { root, prefix } = locate(dir);
  const version = (files: Snapshot) => ({ files, analysis: analyse(root, files, prefix) });
  const deployed = version(readCommit(root, "main"));
  const changed = version(readWorkingTree(root));
  return { root, prefix, deployed, changed, report: compareUsage(deployed.analysis.usage, changed.analysis.usage) };
}

type Call = [name: string, input: unknown];

const reply = (calls: Call[], stop_reason = "tool_use") =>
  ({
    model: MODEL,
    content: calls.map(([name, input], i) => ({ type: "tool_use", id: `call${i}`, name, input })),
    stop_reason,
    usage: { input_tokens: 10, output_tokens: 5 },
  }) as unknown as Anthropic.Beta.BetaMessage;

const tryFix = (edits: Edit[]): Call => ["try_fix", { edits, explanation: "Reads both fields." }];

/** A model that gives these replies in order, and keeps what it was asked. */
function scripted(...replies: Anthropic.Beta.BetaMessage[]) {
  const requests: Request[] = [];
  const ask: Ask = async (request) => {
    requests.push(request);
    const next = replies.shift();
    if (!next) throw new Error("The model was asked more often than expected.");
    return next;
  };
  return { ask, requests };
}

const results = (request: Request) => request.messages.at(-1)!.content as Anthropic.Beta.BetaToolResultBlockParam[];
const quiet = () => {};

describe("the fix agent", () => {
  it("accepts a fix that passes every check", async () => {
    const { ask, requests } = scripted(reply([tryFix(good)]));
    const outcome = await runAgent(task(repository(before, after)), ask, quiet);

    expect(outcome).toMatchObject({ ok: true, tries: 1, edited: ["src/types.ts", "src/worker.ts"] });
    expect(outcome.tokens).toEqual({ input: 10, output: 5 });
    const briefing = requests[0]!.messages[0]!.content as string;
    expect(briefing).toContain('<deployed path="src/types.ts">');
    expect(briefing).toContain('<file path="src/api.ts">');
  });

  it("refuses a fix that only undoes the change, says why, and takes the next try", async () => {
    const { ask, requests } = scripted(reply([tryFix(undone)]), reply([tryFix(good)]));
    const outcome = await runAgent(task(repository(before, after)), ask, quiet);

    expect(outcome).toMatchObject({ ok: true, tries: 2 });
    const [result] = results(requests[1]!);
    expect(result).toMatchObject({ tool_use_id: "call0", is_error: true });
    expect(result!.content).toContain("`amountInPaise` is gone from the worker's data type.");
  });

  it.each([
    ["silences the type checker", [bothFields, reads("job.data.amountInPaise!")], "silences the type checker"],
    ["does not compile", [bothFields, reads("job.data.amount.toUpperCase()")], "Type error at src/worker.ts"],
    ["still breaks queued jobs", [reads("job.data.amountInPaise ?? 0")], "Still breaking on orders"],
    [
      "stops sending the job",
      [...good, { file: "src/api.ts", old_text: '  await orders.add("process", data);\n', new_text: "" }],
      "`process` jobs are no longer sent.",
    ],
  ])("refuses a fix that %s", async (_, edits, problem) => {
    const { ask } = scripted(reply([tryFix(edits)]));
    const outcome = await runAgent(task(repository(before, after)), ask, quiet, 1);

    expect(outcome).toMatchObject({ ok: false, reason: "No fix passed in 1 tries." });
    expect(outcome.ok ? [] : outcome.problems.join("\n")).toContain(problem);
  });

  it("accepts a date turned into text, which is how the queue carries it", async () => {
    const dated = { ...after, "src/types.ts": types("amountInPaise: number;\n  requestedAt?: Date;") };
    const as = (type: string): Edit => ({
      file: "src/types.ts",
      old_text: "  amountInPaise: number;\n  requestedAt?: Date;",
      new_text: `  amount: number;\n  amountInPaise?: number;\n  requestedAt?: ${type};`,
    });
    const attempt = (type: string) =>
      runAgent(task(repository(before, dated)), scripted(reply([tryFix([as(type), good[1]!])])).ask, quiet, 1);

    expect(await attempt("string")).toMatchObject({ ok: true });
    expect(await attempt("boolean")).toMatchObject({
      ok: false,
      problems: [expect.stringContaining("`requestedAt` no longer accepts")],
    });
  });

  it("lets the model read files of the repository and nothing else", async () => {
    const { ask, requests } = scripted(
      reply([
        ["read_file", { path: "src/api.ts" }],
        ["read_file", { path: "../../secret.txt" }],
      ]),
      reply([tryFix(good)]),
    );
    await runAgent(task(repository(before, after)), ask, quiet);

    const [found, missing] = results(requests[1]!);
    expect(found!.content).toContain('new Queue<OrderJob>("orders")');
    expect(missing).toMatchObject({ is_error: true, content: "There is no file with that path." });
  });

  it("does not run a tool input that is incomplete", async () => {
    const { ask, requests } = scripted(
      reply([["try_fix", { edits: [{ file: "src/types.ts" }] }]]),
      reply([tryFix(good)]),
    );
    expect(await runAgent(task(repository(before, after)), ask, quiet)).toMatchObject({ ok: true, tries: 1 });
    expect(results(requests[1]!)[0]!.content).toContain("INVALID_JSON");
  });

  it.each(["max_tokens", "refusal"])("stops on %s without running the tool", async (reason) => {
    const { ask } = scripted(reply([tryFix(good)], reason));
    expect(await runAgent(task(repository(before, after)), ask, quiet)).toMatchObject({ ok: false, tries: 0 });
  });

  it("reminds the model twice when it keeps answering without a tool, then stops", async () => {
    const silent = () => reply([], "end_turn");
    const { ask, requests } = scripted(silent(), silent(), silent());
    expect(await runAgent(task(repository(before, after)), ask, quiet)).toMatchObject({ ok: false });
    expect(requests).toHaveLength(3);
  });

  it("does not count edits that match nothing as a try, and sends the file again", async () => {
    const wrong = { ...bothFields, old_text: "  amountInPaisa: number;" };
    const { ask, requests } = scripted(reply([tryFix([wrong])]), reply([tryFix(good)]));
    const outcome = await runAgent(task(repository(before, after)), ask, quiet, 1);

    expect(outcome).toMatchObject({ ok: true, tries: 1 });
    const [result] = results(requests[1]!);
    expect(result!.content).toContain("appears 0 times");
    expect(result!.content).toContain('<file path="src/types.ts">');
  });
});

describe("edits", () => {
  const files: Snapshot = new Map([["src/a.ts", "const a = 1;\nconst b = 1;\n"]]);
  const create = (file: string) => () => applyEdits(files, [{ file, old_text: "", new_text: "x" }], "");

  it.each(["../a.ts", "/a.ts", "C:/a.ts", "package.json", "node_modules/x/a.ts", ".github/a.ts", "src/a.test.ts"])(
    "cannot touch %s",
    (file) => expect(create(file)).toThrow("only source files can be edited"),
  );

  it("must match exactly one place", () => {
    const edit = { file: "src/a.ts", old_text: "= 1;", new_text: "= 2;" };
    expect(() => applyEdits(files, [edit], "")).toThrow("appears 2 times");
    expect(create("src/a.ts")).toThrow("already exists");
  });
});

describe("asyncguard fix", () => {
  const crlf = Object.fromEntries(Object.entries(after).map(([file, text]) => [file, text.replaceAll("\n", "\r\n")]));
  const read = (dir: string, file: string) => readFileSync(join(dir, file), "utf8");

  async function fix(dir: string, ask: Ask, options: { write?: boolean; confirm?: () => Promise<boolean> } = {}) {
    const printed: string[] = [];
    const code = await runFix({ dir, base: "main", write: false, ...options }, (line) => printed.push(line), ask);
    return { code, printed: printed.join("\n") };
  }

  it("writes a fix that the check then accepts, and keeps Windows line endings", async () => {
    const dir = repository(before, crlf);
    const { code, printed } = await fix(dir, scripted(reply([tryFix(good)])).ask, { write: true });

    expect(code).toBe(0);
    expect(printed).toContain("+  amountInPaise?: number;");
    expect(read(dir, "src/types.ts")).toContain("  amount: number;\r\n  amountInPaise?: number;\r\n");
    expect(run(["check", "--dir", dir, "--base", "main"], quiet)).toBe(0);
  });

  it("leaves the files alone when the answer is no", async () => {
    const dir = repository(before, after);
    const confirm = vi.fn(async () => false);
    const { printed } = await fix(dir, scripted(reply([tryFix(good)])).ask, { confirm });

    expect(confirm).toHaveBeenCalledOnce();
    expect(printed).toContain("Your files were not changed.");
    expect(read(dir, "src/types.ts")).toBe(after["src/types.ts"]);
  });

  it("does not ask the model when nothing is broken", async () => {
    expect(await fix(repository(before), scripted().ask)).toMatchObject({ code: 0 });
  });

  it("does not overwrite a file that changed in the meantime", () => {
    const dir = repository(before, after);
    const seen = readWorkingTree(locate(dir).root);
    writeFileSync(join(dir, "src/types.ts"), "// mine\n");

    expect(() => writeFiles(dir, seen, seen, ["src/types.ts"])).toThrow("nothing was written");
    expect(read(dir, "src/types.ts")).toBe("// mine\n");
  });

  it("takes only the key from a .env file", () => {
    const dir = temporary();
    writeFileSync(join(dir, ".env"), "ANTHROPIC_API_KEY=from-file\nANTHROPIC_BASE_URL=http://elsewhere.example\n");
    const env: NodeJS.ProcessEnv = {};
    loadKey(dir, env);
    expect(env).toEqual({ ANTHROPIC_API_KEY: "from-file" });
  });
});

/** The real SDK against a local stand-in for the API, so nothing is sent out or billed. */
describe("the Claude client", () => {
  it("sends the request the API expects and reads the streamed tool call", async () => {
    const seen: { url?: string; sign?: unknown; beta?: unknown; body: any } = { body: undefined };
    const input = { edits: good, explanation: "Reads both fields." };
    const events = [
      {
        type: "message_start",
        message: {
          id: "msg_1",
          type: "message",
          role: "assistant",
          model: MODEL,
          content: [],
          stop_reason: null,
          usage: { input_tokens: 10, output_tokens: 1 },
        },
      },
      { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t1", name: "try_fix", input: {} } },
      { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 20 } },
      { type: "message_stop" },
    ];
    const server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        Object.assign(seen, {
          url: request.url,
          sign: request.headers.authorization,
          beta: request.headers["anthropic-beta"],
          body: JSON.parse(body),
        });
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""));
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    vi.stubEnv("ANTHROPIC_BASE_URL", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    // Only the dummy key may be used, whatever the shell running the tests has.
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
    vi.stubEnv("ANTHROPIC_CUSTOM_HEADERS", undefined);

    try {
      const outcome = await runAgent(task(repository(before, after)), claude(), quiet);
      expect(outcome).toMatchObject({ ok: true, tries: 1, tokens: { input: 10, output: 20 } });
    } finally {
      server.close();
    }
    expect(seen.url).toContain("/v1/messages");
    expect(seen.sign).toBe("Bearer test-key");
    expect(seen.beta).toContain("server-side-fallback-2026-07-01");
    expect(seen.body).toMatchObject({ model: "claude-opus-5-5", fallbacks: "default", stream: true });
    expect(seen.body.tools.map((t: { name: string }) => t.name)).toEqual(["read_file", "try_fix"]);
  });
});
