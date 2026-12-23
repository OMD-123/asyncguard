import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { chooseProvider, describe, hasKey, loadKey } from "../agent/provider.ts";
import type { CheckResult, FixResult } from "../check-result.ts";
import { createHandler } from "./app.ts";
import type { FixWork } from "./fix.worker.ts";
import { createFixes, type RunFix } from "./fixes.ts";
import { fetchCommits, Refused } from "./github.ts";
import type { Inspection } from "./inspect.ts";
import { createQueue, type Work } from "./queue.ts";
import { Store } from "./store.ts";

const TIME_LIMIT = 120_000;
const FIX_TIME_LIMIT = 15 * 60_000;
const project = fileURLToPath(new URL("../../", import.meta.url));

/** Type checks in a worker thread with its own memory limit, and stops it when it takes too long. */
function inWorker(data: Inspection) {
  return new Promise<CheckResult>((done, fail) => {
    const worker = new Worker(new URL("./analyse.worker.js", import.meta.url), {
      workerData: data,
      resourceLimits: { maxOldGenerationSizeMb: 1024 },
    });
    const timer = setTimeout(() => {
      fail(new Refused("The check took more than two minutes. Name the folder that has the queues."));
      void worker.terminate();
    }, TIME_LIMIT);
    worker.on("message", (message: { result?: CheckResult; error?: string }) => {
      if (message.result) done(message.result);
      else fail(new Refused(message.error ?? "The code could not be read."));
    });
    worker.on("error", (error) => fail(new Refused(`The code could not be read: ${error.message}`)));
    worker.on("exit", () => {
      clearTimeout(timer);
      fail(new Refused("The check stopped before it finished."));
    });
  });
}

const work: Work = async (job, stage) => {
  const temporary = mkdtempSync(join(tmpdir(), "asyncguard-check-"));
  const dir = join(temporary, "repo");
  try {
    stage("Downloading from GitHub");
    const commits = await fetchCommits({ ...job, dir });
    stage("Reading the code");
    const result = await inWorker({ dir, base: commits.base, head: commits.head, folder: job.folder });
    return { result, label: commits.label };
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
};

/**
 * The model that writes fixes, if there is a key for it. A server that others can reach spends its
 * owner's credits for them, so there it has to be asked for with ASYNCGUARD_AI.
 */
function ai() {
  const env = { ...process.env };
  const asked = env.ASYNCGUARD_AI;
  if (asked === "off" || (!local && !asked)) return undefined;
  loadKey(project, env);
  const provider = chooseProvider(env, asked);
  return hasKey(env, provider) ? { provider, env } : undefined;
}

const runFix: RunFix = (input, log) => {
  const found = ai();
  if (!found) throw new Refused("The server has no AI key.");
  return new Promise<FixResult>((done, fail) => {
    const workerData: FixWork = { input, ...found };
    const worker = new Worker(new URL("./fix.worker.js", import.meta.url), {
      workerData,
      resourceLimits: { maxOldGenerationSizeMb: 1024 },
    });
    const timer = setTimeout(() => {
      fail(new Refused("The AI took too long. Try again."));
      void worker.terminate();
    }, FIX_TIME_LIMIT);
    worker.on("message", (message: { log?: string; result?: FixResult; error?: string }) => {
      if (message.log !== undefined) log(message.log);
      else if (message.result) done(message.result);
      else fail(new Refused(message.error ?? "The fix could not be completed."));
    });
    worker.on("error", (error) => fail(error));
    worker.on("exit", () => {
      clearTimeout(timer);
      fail(new Refused("The fix stopped before it finished."));
    });
  });
};

const host = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT) || 8787;
const local = host === "127.0.0.1" || host === "localhost";
const data = resolve(process.env.ASYNCGUARD_DATA || fileURLToPath(new URL("../../data/", import.meta.url)));
const site = fileURLToPath(new URL("../../dist/", import.meta.url));
try {
  chooseProvider({}, process.env.ASYNCGUARD_AI === "off" ? undefined : process.env.ASYNCGUARD_AI);
} catch {
  console.error("ASYNCGUARD_AI must be claude, nemotron or off.");
  process.exit(1);
}

const store = new Store(join(data, "asyncguard.db"));
store.abandonUnfinished();

const handler = createHandler({
  store,
  queue: createQueue(store, work),
  staticDir: existsSync(site) ? site : undefined,
  hosts: local ? new Set(["localhost", "127.0.0.1"]) : undefined,
  ai: {
    info: () => {
      const found = ai();
      if (!found) return null;
      const { name, company } = describe(found.provider);
      return { name, company };
    },
    fixes: createFixes(runFix),
  },
});

createServer(handler).listen(port, host, () => {
  console.log(`AsyncGuard is running at http://${local ? "localhost" : host}:${port}`);
});
