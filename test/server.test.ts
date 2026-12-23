import { writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { CheckRecord, CheckSummary } from "../src/check-result.ts";
import { createHandler, type App } from "../src/server/app.ts";
import { createFixes, type RunFix } from "../src/server/fixes.ts";
import { propose } from "../src/server/fix.ts";
import { checkFolder, checkRef, fetchCommits, parseSource } from "../src/server/github.ts";
import { inspect } from "../src/server/inspect.ts";
import { createQueue, type Work } from "../src/server/queue.ts";
import { Store } from "../src/server/store.ts";
import { app, git, repository, temporary, types } from "./repository.ts";

/** A repository whose second commit renames a field that waiting jobs carry. */
function renamed() {
  const dir = repository(app, { "src/types.ts": types("amountInPaise: number;") }, false);
  git(dir, "add", "-A");
  git(dir, "update-ref", "HEAD", git(dir, "commit-tree", git(dir, "write-tree"), "-p", "main", "-m", "rename"));
  return dir;
}

describe("what may be asked for", () => {
  it("reads repository and pull request addresses", () => {
    expect(parseSource("https://github.com/acme/shop")).toEqual({ owner: "acme", repo: "shop" });
    expect(parseSource("github.com/acme/shop.git")).toEqual({ owner: "acme", repo: "shop" });
    expect(parseSource("acme/shop")).toEqual({ owner: "acme", repo: "shop" });
    expect(parseSource("https://github.com/acme/shop/pull/12/files")).toEqual({ owner: "acme", repo: "shop", pull: 12 });
  });

  it("refuses other hosts, other protocols and tricks", () => {
    for (const input of [
      "https://gitlab.com/acme/shop",
      "http://github.com/acme/shop",
      "file:///etc/passwd",
      "git@github.com:acme/shop.git",
      "https://github.com.evil.test/acme/shop",
      "acme/..",
      "",
    ]) {
      expect(() => parseSource(input), input).toThrow();
    }
  });

  it("refuses refs and folders that Git could take as something else", () => {
    expect(checkRef(" release/1.2 ")).toBe("release/1.2");
    expect(checkRef("")).toBeUndefined();
    expect(() => checkRef("--upload-pack=x")).toThrow();
    expect(() => checkRef("a..b")).toThrow();
    expect(() => checkRef("a b")).toThrow();
    expect(checkFolder("/services/api/")).toBe("services/api");
    expect(() => checkFolder("../secrets")).toThrow();
  });
});

describe("checking two commits of a repository", () => {
  it("downloads the two commits and reports the broken queue", async () => {
    const remote = pathToFileURL(renamed()).href;
    const dir = join(temporary(), "repo");

    const commits = await fetchCommits({ remote, dir, protocol: "file" });
    const result = inspect({ dir, base: commits.base, head: commits.head });

    expect(commits.label).toBe("last commit of the default branch");
    expect(result.verdict).toBe("unsafe");
    expect(result.summary).toMatchObject({ queues: 1, producers: 1, workers: 1 });
    expect(Object.keys(result.after)).toEqual(["src/api.ts", "src/types.ts", "src/worker.ts"]);
    expect(result.before["src/types.ts"]).toContain("amount: number;");
    expect(result.after["src/types.ts"]).toContain("amountInPaise: number;");
    expect(result.findings[0]!.location).toMatch(/^src\/worker\.ts:\d+$/);
  });

  it("keeps what a fix needs, following import shortcuts", async () => {
    const short = (text: string) => text.replace('"./types"', '"@/types"');
    const dir = repository(
      {
        ...app,
        "src/api.ts": short(app["src/api.ts"]) + "\nexport const stop = () => orders.close();\n",
        "src/worker.ts": short(app["src/worker.ts"]).replace("orderId);", "orderId, job.data.amount);"),
        "tsconfig.json": '{ "compilerOptions": { "moduleResolution": "bundler", "paths": { "@/*": ["./src/*"] } } }',
        "src/unrelated.ts": "export const other = 1;\n",
      },
      {},
      false,
    );
    const base = git(dir, "rev-parse", "main");
    writeFileSync(join(dir, "src/types.ts"), types("amountInPaise: number;"));
    writeFileSync(
      join(dir, "src/worker.ts"),
      short(app["src/worker.ts"]).replace("orderId);", "orderId, job.data.amountInPaise);"),
    );
    git(dir, "add", "-A");
    const head = git(dir, "commit-tree", git(dir, "write-tree"), "-p", base, "-m", "rename");

    const { forFix } = inspect({ dir, base, head });

    const names = ["src/api.ts", "src/types.ts", "src/worker.ts", "tsconfig.json"];
    expect(Object.keys(forFix!.after)).toEqual(names);
    expect(Object.keys(forFix!.before)).toEqual(names);
    // A correct fix for these files passes. It changes what the queue carries, which rewords the old
    // error about `close`, a method the stand-in BullMQ types do not have.
    const edits = [
      { file: "src/types.ts", old_text: "amountInPaise: number;", new_text: "amount: number;\n  amountInPaise?: number;" },
      {
        file: "src/api.ts",
        old_text: 'export const orders = new Queue<OrderJob>("orders");',
        new_text: 'export interface Sent extends OrderJob {}\nexport const orders = new Queue<Sent>("orders");',
      },
      { file: "src/worker.ts", old_text: "job.data.amountInPaise);", new_text: "job.data.amountInPaise ?? job.data.amount);" },
    ];
    const content = [{ type: "tool_use", id: "1", name: "try_fix", input: { edits, explanation: "Both." } }];
    const ask = async () => ({ stop_reason: "tool_use", content, usage: {} }) as never;
    const outcome = await propose(forFix!, ask, { name: "Model", company: "Test", tries: 1 }, () => {});
    expect(outcome).toMatchObject({ ok: true, tries: 1 });
  });

  it("says so when the folder holds no TypeScript", async () => {
    const remote = pathToFileURL(renamed()).href;
    const dir = join(temporary(), "repo");
    const commits = await fetchCommits({ remote, dir, protocol: "file" });

    expect(() => inspect({ dir, base: commits.base, head: commits.head, folder: "docs" })).toThrow(/No TypeScript/);
  });

  it("will not use a protocol it was not given", async () => {
    const remote = pathToFileURL(renamed()).href;

    await expect(fetchCommits({ remote, dir: join(temporary(), "repo") })).rejects.toThrow(/Could not download/);
  });
});

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

async function start(work: Work, perMinute?: number, ai?: App["ai"]) {
  const store = new Store(":memory:");
  const queue = createQueue(store, work);
  const server = createServer(createHandler({ store, queue, hosts: new Set(["127.0.0.1"]), perMinute, ai }));
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const api = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
  const url = `${api}/checks`;

  const call = (client: string, method = "GET", path = "", body?: unknown) =>
    fetch(url + path, {
      method,
      headers: { "X-Client": client, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  return { queue, call, api };
}

const mine = "a".repeat(32);
const theirs = "b".repeat(32);
const result = { verdict: "safe" } as unknown as Awaited<ReturnType<Work>>["result"];

describe("the HTTP API", () => {
  it("runs a check and keeps it in the history of the browser that asked", async () => {
    const { queue, call } = await start(async () => ({ result, label: "pull request 3" }));

    const created = await call(mine, "POST", "", { source: "acme/shop/pull/3" });
    expect(created.status).toBe(202);
    const { id } = (await created.json()) as CheckSummary;
    await queue.idle();

    const check = (await (await call(mine, "GET", `/${id}`)).json()) as CheckRecord;
    expect(check).toMatchObject({ repo: "acme/shop", status: "done", verdict: "safe", result: { verdict: "safe" } });
    expect(await (await call(mine)).json()).toHaveLength(1);
    expect(await (await call(theirs)).json()).toEqual([]);

    expect((await call(theirs, "DELETE", `/${id}`)).status).toBe(404);
    expect((await call(mine, "DELETE", `/${id}`)).status).toBe(204);
  });

  it("stores a failed check without leaking the reason it did not expect", async () => {
    const { queue, call } = await start(async () => {
      throw new Error("C:/secret/path");
    });
    const silent = console.error;
    console.error = () => {};

    const { id } = (await (await call(mine, "POST", "", { source: "acme/shop" })).json()) as CheckSummary;
    await queue.idle();
    console.error = silent;

    const check = (await (await call(mine, "GET", `/${id}`)).json()) as CheckRecord;
    expect(check).toMatchObject({ status: "failed", error: "The check could not be completed." });
  });

  it("turns away bad requests and too many of them", async () => {
    const { call } = await start(async () => ({ result, label: "" }), 1);

    expect((await call(mine, "POST", "", { source: "https://example.com/x" })).status).toBe(400);
    expect((await call("short")).status).toBe(400);
    expect((await call(mine, "POST", "", { source: "acme/shop" })).status).toBe(202);
    expect((await call(mine, "POST", "", { source: "acme/shop" })).status).toBe(429);
  });
});

describe("the AI fix API", () => {
  const files = { "a.ts": "export const a = 1;\n" };
  const nemotron = () => ({ name: "Nemotron", company: "NVIDIA" });

  async function fixServer(run: RunFix, info: () => ReturnType<NonNullable<App["ai"]>["info"]> = nemotron) {
    const fixes = createFixes(run);
    const { api } = await start(async () => ({ result, label: "" }), undefined, { info, fixes });
    const post = (client: string, body: unknown) =>
      fetch(`${api}/fixes`, {
        method: "POST",
        headers: { "X-Client": client, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    const get = (client: string, id: string) => fetch(`${api}/fixes/${id}`, { headers: { "X-Client": client } });
    return { api, fixes, post, get };
  }

  it("runs a fix and shows it only to the browser that asked", async () => {
    const { api, fixes, post, get } = await fixServer(async (_, log) => {
      log("Try 1: passed every check.");
      return { ok: true, explanation: "Done.", files, tries: 1 };
    });
    expect(await (await fetch(`${api}/health`)).json()).toEqual({ ok: true, ai: nemotron() });

    const created = await post(mine, { before: files, after: files });
    expect(created.status).toBe(202);
    const { id } = (await created.json()) as { id: string };
    await fixes.idle();

    expect(await (await get(mine, id)).json()).toMatchObject({
      status: "done",
      log: ["Try 1: passed every check."],
      result: { ok: true, files },
    });
    expect((await get(theirs, id)).status).toBe(404);
  });

  it("takes the files from a check that is named", async () => {
    const kept = { before: files, after: { "a.ts": "export const a = 2;\n" }, prefix: "" };
    let given: unknown;
    const fixes = createFixes(async (input) => {
      given = input;
      return { ok: false, reason: "", problems: [], tries: 0 };
    });
    const work = async () => ({ result: { verdict: "unsafe", forFix: kept } as never, label: "" });
    const { queue, call, api } = await start(work, undefined, { info: nemotron, fixes });
    const post = (body: unknown) =>
      fetch(`${api}/fixes`, {
        method: "POST",
        headers: { "X-Client": mine, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    const { id } = (await (await call(mine, "POST", "", { source: "acme/shop" })).json()) as CheckSummary;
    await queue.idle();

    expect((await post({ check: id })).status).toBe(202);
    await fixes.idle();
    expect(given).toEqual(kept);

    const unknown = await post({ check: "0".repeat(36) });
    expect(await unknown.json()).toEqual({ error: "Run this check again, then ask for the fix." });
    const long = await post({ before: { "a.ts": "x".repeat(2_000_000) }, after: files });
    expect(await long.json()).toEqual({ error: "The request is too long." });
  });

  it("refuses bad files, and everything when there is no key", async () => {
    const run = async () => ({ ok: false as const, reason: "", problems: [], tries: 0 });
    const { post } = await fixServer(run);
    expect((await post(mine, { before: files, after: { "../x.ts": "" } })).status).toBe(400);
    expect((await post("short", { before: files, after: files })).status).toBe(400);

    const none = await fixServer(run, () => null);
    expect((await none.post(mine, { before: files, after: files })).status).toBe(503);
  });
});
