import type { CheckResult } from "../check-result.ts";
import { Refused } from "./github.ts";
import type { Store } from "./store.ts";

export interface Job {
  id: string;
  remote: string;
  pull?: number;
  base?: string;
  head?: string;
  folder?: string;
}

export type Work = (job: Job, stage: (text: string) => void) => Promise<{ result: CheckResult; label: string }>;

/**
 * Runs checks one at a time, so that a burst of requests cannot exhaust the machine. Waiting
 * requests are limited too, and every outcome is written to the store.
 */
export function createQueue(store: Store, work: Work, capacity = 10) {
  const waiting: Job[] = [];
  let running: Promise<void> | undefined;

  async function drain() {
    for (let job = waiting.shift(); job; job = waiting.shift()) {
      const { id } = job;
      store.update(id, { status: "running" });
      try {
        const { result, label } = await work(job, (stage) => store.update(id, { stage }));
        store.update(id, { status: "done", stage: null, label, verdict: result.verdict, result });
      } catch (error) {
        if (!(error instanceof Refused)) console.error(`Check ${id} failed:`, error);
        const message = error instanceof Refused ? error.message : "The check could not be completed.";
        store.update(id, { status: "failed", stage: null, error: message });
      }
    }
    running = undefined;
  }

  return {
    get full() {
      return waiting.length >= capacity;
    },
    add(job: Job) {
      waiting.push(job);
      store.update(job.id, { stage: "Waiting in line" });
      // Starts after the caller has answered its request.
      running ??= Promise.resolve().then(drain);
    },
    /** Resolves when nothing is left to do. */
    idle: async () => {
      await running;
    },
  };
}
