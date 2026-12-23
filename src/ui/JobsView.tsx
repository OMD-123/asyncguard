import type { SampleJob } from "../core/replay.ts";
import { Icon } from "./icons.tsx";
import type { Mode } from "./project/check.ts";
import { json, modes, saw, status } from "./runs.tsx";

interface Props {
  job?: string;
  jobs: string[];
  onJob: (job: string) => void;
  mode: Mode;
  onMode: (mode: Mode) => void;
  runs: SampleJob[];
  tick: number;
  onReplay: () => void;
  picked?: number;
  onPick: (id: number) => void;
}

/** Sample jobs of one job type, going through a worker one after another. */
export function JobsView({ job, jobs, onJob, mode, onMode, runs, tick, onReplay, picked, onPick }: Props) {
  const shown = runs.find((r) => r.id === picked) ?? runs.find((r) => r.outcome !== "ok") ?? runs[0];

  return (
    <div>
      <div className="toolbar">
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
      </div>

      {!shown ? (
        <p className="nothing">
          {mode === "waiting" ? "No job of this type can be waiting." : "Nothing sends this job after your change."}
        </p>
      ) : (
        <div className="jobs">
          <div className="panel table">
            {runs.map((run, i) => {
              const now = status(run, i, tick);
              return (
                <button key={run.id} type="button" className={now.state} aria-pressed={shown.id === run.id} onClick={() => onPick(run.id)}>
                  <span className="state">
                    <i className="dot" />
                    {now.label}
                  </span>
                  <span>#{run.id}</span>
                  <span className="saw">{now.done ? saw(run.problems) : ""}</span>
                </button>
              );
            })}
          </div>

          <div className="panel detail">
            <h2>Job #{shown.id} (sample data)</h2>
            <pre>{json(shown.data, shown.problems)}</pre>
            <h2>What the {modes[mode].worker} reads</h2>
            {shown.problems.length === 0 ? (
              <p className="good">Every field the worker needs is there.</p>
            ) : (
              <ul>
                {shown.problems.map((p, i) => (
                  <li key={i} className={p.unsure ? "review" : "breaking"}>
                    {p.path ? (
                      <>
                        <code>job.data.{p.path}</code> is <b>{p.actual}</b>
                      </>
                    ) : p.expected ? (
                      <>
                        The job is <b>{p.actual}</b>
                      </>
                    ) : (
                      <b>There is {p.actual}</b>
                    )}
                    {p.expected && <>, needs {p.expected}</>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
