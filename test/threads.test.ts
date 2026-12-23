import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { createTurns, heapFor, inThread, type ThreadJob } from "../src/server/threads.ts";

const folder = mkdtempSync(join(tmpdir(), "asyncguard-threads-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

function job(code: string, changes: Partial<ThreadJob> = {}): ThreadJob {
  const file = join(folder, `${Math.random().toString(36).slice(2)}.mjs`);
  writeFileSync(file, `import { parentPort, workerData } from "node:worker_threads";\n${code}`);
  return {
    file: pathToFileURL(file),
    data: "files",
    heap: 64,
    limit: 30_000,
    slow: "Too slow.",
    big: "Too big.",
    stopped: "Stopped.",
    ...changes,
  };
}

describe("the worker threads of the server", () => {
  it("give one job most of a small server, and more where there is room", () => {
    expect(heapFor(512 * 2 ** 20)).toBe(312);
    expect(heapFor(256 * 2 ** 20)).toBe(256);
    expect(heapFor(8 * 2 ** 30)).toBe(1024);
    // Nothing limits the process, or the limit is not known.
    expect(heapFor(0)).toBe(1024);
  });

  it("run one at a time, and carry on after a failure", async () => {
    const turns = createTurns();
    const events: string[] = [];
    const work = (name: string, fails = false) => () =>
      new Promise<void>((done, fail) => {
        events.push(`${name} starts`);
        setTimeout(() => {
          events.push(`${name} ends`);
          if (fails) fail(new Error(name));
          else done();
        }, 20);
      });
    expect(turns.busy).toBe(false);
    const first = turns.run(work("check", true));
    const second = turns.run(work("fix"));
    expect(turns.busy).toBe(true);
    await expect(first).rejects.toThrow("check");
    await second;
    expect(events).toEqual(["check starts", "check ends", "fix starts", "fix ends"]);
    expect(turns.busy).toBe(false);
  });

  it("pass on lines and then the answer", async () => {
    const lines: string[] = [];
    const code = `parentPort.postMessage({ log: "reading " + workerData }); parentPort.postMessage({ result: "done" });`;
    await expect(inThread(job(code, { log: (line) => lines.push(line) }))).resolves.toBe("done");
    expect(lines).toEqual(["reading files"]);
  });

  it("end a job that needs too much memory, without ending the server", async () => {
    const code = `const kept = []; for (;;) kept.push(new Array(100000).fill({ a: 1 }));`;
    await expect(inThread(job(code, { heap: 32 }))).rejects.toThrow("Too big.");
  });

  it("say why there is no answer", async () => {
    await expect(inThread(job(`setInterval(() => {}, 1000);`, { limit: 200 }))).rejects.toThrow("Too slow.");
    await expect(inThread(job(``))).rejects.toThrow("Stopped.");
    await expect(inThread(job(`parentPort.postMessage({ error: "No queues." });`))).rejects.toThrow("No queues.");
    await expect(inThread(job(`throw new Error("broken");`))).rejects.toThrow("broken");
  });
});
