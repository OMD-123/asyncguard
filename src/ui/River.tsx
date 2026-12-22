import type { SampleJob } from "../core/replay.ts";
import { Icon } from "./icons.tsx";
import type { Mode } from "./project/check.ts";
import { modes, saw, status } from "./runs.tsx";

interface Props {
  job?: string;
  jobs: string[];
  onJob: (job: string) => void;
  mode: Mode;
  onMode: (mode: Mode) => void;
  runs: SampleJob[];
  tick: number;
  onReplay: () => void;
  onOpen: (id?: number) => void;
}

/** The sample jobs of one job type, going through the worker one after another. */
export function River({ job, jobs, onJob, mode, onMode, runs, tick, onReplay, onOpen }: Props) {
  const done = runs.filter((_, i) => tick > i + 1);
  const count = (outcome: SampleJob["outcome"]) => done.filter((j) => j.outcome === outcome).length;

  return (
    <section className="river" aria-label="Queue replay">
      <header>
        <p className="label">Queue replay</p>
        <select value={job ?? ""} onChange={(e) => onJob(e.target.value)} aria-label="Job type">
          {jobs.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
        <div className="switch" role="group" aria-label="Direction">
          {(["waiting", "new"] as const).map((value) => (
            <button key={value} type="button" aria-pressed={mode === value} onClick={() => onMode(value)}>
              {modes[value].label}
            </button>
          ))}
        </div>
        <button type="button" className="btn small" onClick={onReplay} disabled={runs.length === 0}>
          <Icon name="reset" size={13} /> Replay
        </button>
        <p className="tally">
          {count("ok")} read · {count("check")} check · {count("broken")} broken
        </p>
        <button type="button" className="link" onClick={() => onOpen()}>
          Open inspector <Icon name="arrow" size={13} />
        </button>
      </header>

      {runs.length === 0 ? (
        <p className="muted pad">
          {mode === "waiting" ? "No job of this type can be waiting." : "Nothing sends this job after your change."}
        </p>
      ) : (
        <ol>
          {runs.map((run, i) => {
            const now = status(run, i, tick);
            return (
              <li key={run.id} className={now.state}>
                <button type="button" onClick={() => onOpen(run.id)}>
                  <i />
                  <b>{now.label}</b>
                  <code>job #{run.id}</code>
                  <small>{now.done ? saw(run.problems) : `for the ${modes[mode].worker}`}</small>
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
