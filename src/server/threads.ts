import { Worker } from "node:worker_threads";
import { Refused } from "./github.ts";

/**
 * The memory one job may use, in MB. On a small host, running out should end that job with a
 * message, not the whole server.
 */
export function heapFor(available = process.constrainedMemory?.() ?? 0): number {
  const mb = available / 2 ** 20;
  return mb > 0 && mb < 1224 ? Math.max(256, Math.round(mb - 200)) : 1024;
}

/** A check and a fix each take a large part of a small server's memory, so they take turns. */
export function createTurns() {
  let inLine = 0;
  let last: Promise<unknown> = Promise.resolve();
  return {
    get busy() {
      return inLine > 0;
    },
    run<T>(job: () => Promise<T>): Promise<T> {
      inLine++;
      const done = last.then(job).finally(() => inLine--);
      last = done.catch(() => {});
      return done;
    },
  };
}

export interface ThreadJob {
  file: URL;
  data: unknown;
  heap: number;
  /** How long it may take, in milliseconds. */
  limit: number;
  /** What to say when it takes too long, needs too much memory, or stops without an answer. */
  slow: string;
  big: string;
  stopped: string;
  /** What a crash of the worker is reported as. */
  broke?: (error: Error) => Error;
  log?: (line: string) => void;
}

/** Runs a worker, and answers only once it has stopped, so that its memory is free for the next job. */
export function inThread<T>({ file, data, heap, limit, slow, big, stopped, broke, log }: ThreadJob): Promise<T> {
  return new Promise<T>((done, fail) => {
    const worker = new Worker(file, { workerData: data, resourceLimits: { maxOldGenerationSizeMb: heap } });
    let answer: (() => void) | undefined;
    const stop = (next: () => void) => {
      answer ??= next;
      void worker.terminate();
    };
    const timer = setTimeout(() => stop(() => fail(new Refused(slow))), limit);
    worker.on("message", (message: { log?: string; result?: T; error?: string }) => {
      if (message.log !== undefined) log?.(message.log);
      else if (message.result) stop(() => done(message.result!));
      else stop(() => fail(new Refused(message.error ?? stopped)));
    });
    worker.on("error", (error: Error & { code?: string }) => {
      const reason = error.code === "ERR_WORKER_OUT_OF_MEMORY" ? new Refused(big) : (broke?.(error) ?? error);
      answer ??= () => fail(reason);
    });
    worker.on("exit", () => {
      clearTimeout(timer);
      (answer ?? (() => fail(new Refused(stopped))))();
    });
  });
}
