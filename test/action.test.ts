import { readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runAction } from "../src/github/action.ts";
import { app, git, repository, temporary, types } from "./repository.ts";

interface Call {
  method: string;
  url: string;
  token?: string;
  body: string;
}

/** A stand-in for the comment endpoints of the GitHub API. */
let server: Server;
let api = "";
let calls: Call[] = [];
let existing: unknown[] = [];
let status = 200;

beforeAll(async () => {
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      calls.push({ method: request.method!, url: request.url!, token: request.headers.authorization, body });
      // The scan blocks this process for seconds, so a kept connection would be stale in the next test.
      response.writeHead(status, { "content-type": "application/json", connection: "close" });
      response.end(JSON.stringify(request.method === "GET" ? existing : {}));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  api = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(() => server.close());

beforeEach(() => {
  calls = [];
  existing = [];
  status = 200;
});

/** Runs the action the way GitHub sets it up for a pull request on `dir`. */
async function invoke(dir: string, inputs: Record<string, string> = {}, event?: object) {
  const scratch = temporary();
  const paths = {
    GITHUB_EVENT_PATH: join(scratch, "event.json"),
    GITHUB_STEP_SUMMARY: join(scratch, "summary.md"),
    GITHUB_OUTPUT: join(scratch, "output"),
  };
  const pullRequest = () => ({ pull_request: { number: 7, base: { sha: git(dir, "rev-parse", "main") } } });
  writeFileSync(paths.GITHUB_EVENT_PATH, JSON.stringify(event ?? pullRequest()));
  writeFileSync(paths.GITHUB_STEP_SUMMARY, "");
  writeFileSync(paths.GITHUB_OUTPUT, "");

  const log: string[] = [];
  const code = await runAction(
    { ...paths, GITHUB_WORKSPACE: dir, GITHUB_API_URL: api, GITHUB_REPOSITORY: "o/r", GITHUB_TOKEN: "t0ken", ...inputs },
    (line) => log.push(line),
  );
  return {
    code,
    log,
    summary: readFileSync(paths.GITHUB_STEP_SUMMARY, "utf8"),
    output: readFileSync(paths.GITHUB_OUTPUT, "utf8"),
  };
}

const unsafe = () => repository(app, { "src/types.ts": types("amountInPaise: number;") });

describe("GitHub Action", { timeout: 120_000 }, () => {
  it("fails, marks the lines and comments once for an unsafe change", async () => {
    const result = await invoke(unsafe());

    expect(result.code).toBe(1);
    expect(result.output).toBe("verdict=unsafe\n");
    expect(result.summary).toContain("Unsafe to deploy");
    expect(result.log.some((line) => /^::error file=src\/\w+\.ts,line=\d+,title=AsyncGuard%3A orders/.test(line))).toBe(
      true,
    );
    expect(calls.map((c) => [c.method, c.url])).toEqual([
      ["GET", "/repos/o/r/issues/7/comments?per_page=100&page=1"],
      ["POST", "/repos/o/r/issues/7/comments"],
    ]);
    expect(calls[1]!.token).toBe("Bearer t0ken");
    expect(JSON.parse(calls[1]!.body).body).toMatch(/^<!-- asyncguard \. -->\n## AsyncGuard: Unsafe to deploy/);
  });

  it("rewrites its earlier comment and leaves a person's comment alone", async () => {
    existing = [
      { id: 1, body: "<!-- asyncguard . -->\nquoted", user: { type: "User" } },
      { id: 2, body: "<!-- asyncguard . -->\nold result", user: { type: "Bot" } },
    ];
    await invoke(unsafe());

    expect(calls.at(-1)).toMatchObject({ method: "PATCH", url: "/repos/o/r/issues/comments/2" });
  });

  it("passes quietly when nothing changed", async () => {
    const result = await invoke(repository(app));

    expect(result.code).toBe(0);
    expect(result.output).toBe("verdict=safe\n");
    expect(calls.map((c) => c.method)).toEqual(["GET"]);
  });

  it("fails on review items only when strict", async () => {
    const dir = repository(app, { "src/types.ts": types("amount: number;\n  paidAt?: Date;") });

    expect((await invoke(dir, { INPUT_COMMENT: "false" })).code).toBe(0);
    expect((await invoke(dir, { INPUT_COMMENT: "false", INPUT_STRICT: "true" })).code).toBe(1);
    expect(calls).toEqual([]);
  });

  it("keeps its verdict when it may not comment, as on a fork", async () => {
    status = 403;
    const result = await invoke(unsafe());

    expect(result.code).toBe(1);
    expect(result.log.some((line) => line.startsWith("::warning::AsyncGuard could not comment"))).toBe(true);
  });

  it("fetches the base commit that a shallow checkout lacks", async () => {
    const origin = repository(app);
    const base = git(origin, "rev-parse", "main");
    git(origin, "reset", "--quiet", "--hard", base);
    writeFileSync(join(origin, "src/types.ts"), types("amountInPaise: number;"));
    git(origin, "add", "-A");
    const head = git(origin, "commit-tree", git(origin, "write-tree"), "-p", base, "-m", "change");
    git(origin, "update-ref", "refs/heads/change", head);

    const clone = join(temporary(), "clone");
    git(origin, "clone", "--quiet", "--depth=1", "--branch=change", pathToFileURL(origin).href, clone);
    const event = { pull_request: { number: 7, base: { sha: base } } };
    const result = await invoke(clone, { INPUT_COMMENT: "false" }, event);

    expect(result.log.at(-1)).toContain("Unsafe to deploy");
    expect(result.code).toBe(1);
  });

  it("explains that there is nothing to compare with on a new branch", async () => {
    const result = await invoke(repository(app), {}, { before: "0".repeat(40) });

    expect(result.code).toBe(2);
    expect(result.log[0]).toContain("Set the `base` input");
  });

  it("keeps text from the code from starting a command or notifying anyone", async () => {
    const before = { "src/types.ts": types(`amount: number;\n  "a@team\\n::stop": string;`) };
    const dir = repository({ ...app, ...before }, { "src/types.ts": types("amount: number;") });
    const result = await invoke(dir);

    expect(result.log.every((line) => !line.includes("\n"))).toBe(true);
    expect(result.summary).not.toContain("a@team");
    expect(result.summary).not.toMatch(/^::/m);
  });
});
