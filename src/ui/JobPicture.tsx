import type { Problem, SampleJob } from "../core/replay.ts";
import { Status } from "./icons.tsx";
import { levels, sampleRuns, type Mode, type Result } from "./project/check.ts";

interface Example {
  queue: string;
  mode: Mode;
  run: SampleJob;
}

/** The sample job that shows the worst problem, or a healthy one when nothing is wrong. */
function exampleOf({ findings, contracts }: Result): Example | undefined {
  const wrong = levels.flatMap((level) => (level === "safe" ? [] : findings.filter((f) => f.level === level)));

  for (const finding of wrong) {
    const order: Mode[] = finding.direction === "new-jobs" ? ["new", "waiting"] : ["waiting", "new"];
    for (const contract of contracts.filter((c) => c.job === finding.job || c.queue === finding.job)) {
      for (const mode of order) {
        const run = sampleRuns(contract)[mode].find((r) => r.outcome !== "ok");
        if (run) return { queue: contract.queue, mode, run };
      }
    }
  }

  // Some problems cannot be shown with one job. A healthy job would then be misleading.
  if (wrong.length > 0) return undefined;
  for (const contract of contracts) {
    const run = sampleRuns(contract).waiting[0];
    if (run) return { queue: contract.queue, mode: "waiting", run };
  }
  return undefined;
}

const words: Record<Mode, { job: string; from: (queue: string) => string; reader: string }> = {
  waiting: {
    job: "A job that is already waiting",
    from: (queue) => `Your old code put it in the ${queue} queue.`,
    reader: "Your new code reads it",
  },
  new: {
    job: "A job made after your change",
    from: (queue) => `It goes into the ${queue} queue, where an old worker can still pick it up.`,
    reader: "Your old code reads it",
  },
};

const then = {
  ok: "Everything it needs is there, so this job works.",
  check: "It may still work. Check how your code reads it.",
  broken: "So this job would fail.",
};

function Sentence({ problem }: { problem: Problem }) {
  if (!problem.path && !problem.expected) return <>No worker takes this job any more.</>;
  const name = problem.path ? <code>{problem.path}</code> : <>The job</>;
  if (problem.actual === "undefined") return <>{name} is not on this job.</>;
  if (problem.expected === "Date") return <>{name} arrives as text, not as a date.</>;
  return (
    <>
      {name} is <code>{problem.actual}</code>, but this code expects <code>{problem.expected}</code>.
    </>
  );
}

/** One job shown like a file, next to what the code on the other side makes of it. */
export function JobPicture({ result }: { result: Result }) {
  const example = exampleOf(result);
  if (!example) return null;

  const { queue, mode, run } = example;
  const { job, from, reader } = words[mode];
  const fields = run.data && typeof run.data === "object" ? Object.entries(run.data) : [];
  const about = (name: string) =>
    run.problems.find((p) => p.path === name || p.path.startsWith(`${name}.`) || p.path.startsWith(`${name}[]`));
  const absent = run.problems.filter((p) => p.actual === "undefined" && /^[^.[]+$/.test(p.path));
  const state = run.outcome === "broken" ? "breaking" : run.outcome === "check" ? "review" : "ok";

  return (
    <section className="picture" aria-label="Example job">
      <div className="card job">
        <div className="card-head">
          <h2>{job}</h2>
          <p>{from(queue)}</p>
        </div>
        <dl>
          {fields.map(([name, value]) => {
            const problem = about(name);
            return (
              <div key={name} className={problem ? (problem.unsure ? "unsure" : "bad") : undefined}>
                <dt>{name}</dt>
                <dd>{JSON.stringify(value)}</dd>
              </div>
            );
          })}
          {absent.map((p) => (
            <div key={p.path} className="gone">
              <dt>{p.path}</dt>
              <dd>missing</dd>
            </div>
          ))}
        </dl>
      </div>

      <div className="card reader">
        <div className="card-head">
          <h2>{reader}</h2>
        </div>
        {run.problems.length > 0 && (
          <ul>
            {run.problems.map((problem) => (
              <li key={problem.path}>
                <Sentence problem={problem} />
              </li>
            ))}
          </ul>
        )}
        <p className={`then ${state}`}>
          <Status tone={state} size={18} />
          {then[run.outcome]}
        </p>
      </div>
    </section>
  );
}
