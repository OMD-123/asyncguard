import { compareContract, conclude, type Contract, type Draft } from "../core/compare.ts";
import type { Report, Shape } from "../core/types.ts";
import type { Producer, Usage, Worker } from "./find.ts";
import { combine, strictest, unknown } from "./shape.ts";

/** What one job carries and what reads it. Parts that do not exist are left out. */
export type JobContract = { job: string; queue: string } & Partial<Contract>;

export interface Comparison extends Omit<Report, "errors"> {
  /** Assumptions that were made and code that could not be read. */
  notes: string[];
  contracts: JobContract[];
}

const readType = (workers: Worker[]): Shape | undefined =>
  workers.length === 0
    ? undefined
    : strictest(
        workers.map(
          (w) => w.data ?? unknown("The worker has no data type. Write `new Worker<YourType>(...)` to check it."),
        ),
      );

/** The names a set of workers accepts, or undefined when at least one accepts every name. */
function accepted(workers: Worker[]): Set<string> | undefined {
  if (workers.length === 0 || workers.some((w) => !w.handles)) return undefined;
  return new Set(workers.flatMap((w) => [...w.handles!]));
}

function compareQueue(queue: string, old: Usage, next: Usage, notes: Set<string>) {
  const on = <T extends { queue: string }>(list: T[]) => list.filter((item) => item.queue === queue);
  const oldWorkers = on(old.workers);
  const newWorkers = on(next.workers);
  const oldProducers = on(old.producers);
  const newProducers = on(next.producers);
  const jobs: string[] = [];
  const drafts: Draft[] = [];
  const contracts: JobContract[] = [];

  if (oldWorkers.length > 0 && newWorkers.length === 0) {
    drafts.push({
      job: queue,
      path: "",
      direction: "waiting-jobs",
      level: "breaking",
      title: `The worker for queue \`${queue}\` was removed or renamed`,
      detail: "Jobs already waiting on this queue would never be processed.",
      fix: "Keep the old worker running until the queue is empty.",
      location: oldWorkers[0]!.location,
    });
    const waiting = readType(oldWorkers)!;
    contracts.push({ job: queue, queue, sentBefore: oldProducers.length ? combine(oldProducers.map((p) => p.data)) : waiting });
    return { jobs: [queue], drafts, contracts };
  }

  const existed = oldWorkers.length > 0 || oldProducers.length > 0;
  const workerElsewhere = oldWorkers.length === 0 && newWorkers.length === 0;
  const readBefore = readType(oldWorkers);
  const readAfter = readType(newWorkers);
  const handlesBefore = accepted(oldWorkers);
  const handlesAfter = accepted(newWorkers);

  let names = [
    ...new Set([
      ...[...oldProducers, ...newProducers].map((p) => p.job),
      ...(handlesBefore ?? []),
      ...(handlesAfter ?? []),
    ]),
  ].filter((name) => name !== "*");
  if (names.length === 0) names = ["*"];

  for (const name of names) {
    const label = name === "*" ? queue : `${queue} / ${name}`;
    jobs.push(label);

    const sends = (p: Producer) => name === "*" || p.job === name || p.job === "*";
    const before = oldProducers.filter(sends);
    const after = newProducers.filter(sends);
    const workerAt = newWorkers[0]?.location ?? oldWorkers[0]?.location;
    const producerAt = after[0]?.location ?? before[0]?.location;
    const location = producerAt ?? workerAt;
    const add = (draft: Omit<Draft, "job" | "location" | "path">) =>
      drafts.push({ ...draft, job: label, path: "", location });

    const producerElsewhere = before.length === 0 && after.length === 0;
    const handledBefore = !handlesBefore || handlesBefore.has(name);
    const handledAfter = !handlesAfter || handlesAfter.has(name);

    if (name !== "*") {
      const queued = before.length > 0 || (producerElsewhere && !!handlesBefore?.has(name));
      if (queued && handledBefore && !handledAfter) {
        add({
          direction: "waiting-jobs",
          level: "breaking",
          title: `The new worker has no \`case\` for \`${name}\` jobs`,
          detail: "Jobs with this name that are already waiting would fail or be skipped.",
          fix: "Keep the old case until those jobs are processed.",
        });
      }
      if (after.length > 0 && !handledAfter) {
        add({
          direction: "same-release",
          level: "breaking",
          title: `New code sends \`${name}\` jobs, but the new worker has no \`case\` for them`,
          detail: "These jobs would fail or be skipped.",
          fix: "Add the case to the worker.",
        });
      }
      if (after.length > 0 && handledAfter && !handledBefore) {
        add({
          direction: "new-jobs",
          level: "breaking",
          title: `Old workers have no \`case\` for \`${name}\` jobs`,
          detail: "During a rollout, an old worker can pick up one of these jobs.",
          fix: "Deploy every worker before anything sends this job.",
        });
      }
      if (!handledAfter) continue;
    }

    const sentBefore = before.length > 0 ? combine(before.map((p) => p.data)) : undefined;
    const sentAfter = after.length > 0 ? combine(after.map((p) => p.data)) : undefined;

    if (!existed) {
      add({
        direction: "new-jobs",
        level: "safe",
        title: `\`${label}\` is a new queue`,
        detail: "No jobs are waiting. New ones stay queued until a worker runs.",
      });
    }

    let contract: Contract | undefined;
    if (workerElsewhere) {
      notes.add(`Queue "${queue}" has no worker here. It is assumed to expect what was sent before.`);
      const assumed = sentBefore ?? sentAfter;
      if (assumed) {
        contract = { sentBefore, readBefore: assumed, sentAfter, readAfter: assumed, externalWorker: true };
      }
    } else if (producerElsewhere) {
      notes.add(`Queue "${queue}" has no producer here. It is assumed to send what the old worker expects.`);
      if (readBefore && readAfter) contract = { sentBefore: readBefore, readBefore, readAfter };
    } else if (readAfter) {
      contract = existed
        ? { sentBefore, readBefore: readBefore ?? sentBefore ?? readAfter, sentAfter, readAfter }
        : { sentAfter, readBefore: readAfter, readAfter };
    } else {
      notes.add(`No worker was found for the new queue "${queue}".`);
    }

    contracts.push({ job: label, queue, ...contract });

    if (contract) {
      // Waiting jobs fail in the worker. Everything else starts where the job is sent.
      const found = compareContract(label, contract);
      drafts.push(
        ...found.map((d) => ({ ...d, location: d.direction === "waiting-jobs" ? (workerAt ?? location) : location })),
      );
    }
  }

  return { jobs, drafts, contracts };
}

/** Compares the queues, producers and workers found in two versions of the code. */
export function compareUsage(old: Usage, next: Usage): Comparison {
  const names = (list: { queue: string }[]) => list.map((item) => item.queue);
  const queues = [...new Set([old.producers, old.workers, next.producers, next.workers].flatMap(names))].sort();

  const notes = new Set<string>();
  const results = queues.map((queue) => compareQueue(queue, old, next, notes));
  const jobs = results.flatMap((r) => r.jobs);
  const report = conclude(
    jobs,
    results.flatMap((r) => r.drafts),
  );

  const gaps = [...new Set([...next.gaps, ...old.gaps])];
  // Code that could not be read was not checked, so the result cannot be called safe.
  if ((report.verdict === "safe" || report.verdict === "empty") && gaps.length > 0) {
    report.verdict = "review";
    report.plan = ["Check the code listed in the notes by hand, then deploy the workers before the producers."];
  }

  return { ...report, jobs, notes: [...gaps, ...notes], contracts: results.flatMap((r) => r.contracts) };
}
