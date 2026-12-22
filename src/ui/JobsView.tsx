import type { SampleJob } from "../core/replay.ts";
import type { Mode } from "./project/check.ts";
import { json, modes, saw, status } from "./runs.tsx";

interface Props {
  job?: string;
  mode: Mode;
  runs: SampleJob[];
  tick: number;
  picked?: number;
  onPick: (id: number) => void;
}

export function JobsView({ job, mode, runs, tick, picked, onPick }: Props) {
  const shown = runs.find((r) => r.id === picked) ?? runs.find((r) => r.outcome !== "ok") ?? runs[0];
  if (!shown) return <p className="nothing">No sample jobs for this direction.</p>;

  return (
    <div className="jobs">
      <div className="card table">
        <div className="head label">
          <span>Status</span>
          <span>Job</span>
          <span>What the {modes[mode].worker} saw</span>
        </div>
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

      <div className="card detail">
        <p className="label">
          Job #{shown.id} of {job}, as stored (sample data)
        </p>
        <pre>{json(shown.data, shown.problems)}</pre>
        <p className="label">What the worker reads</p>
        {shown.problems.length === 0 ? (
          <p className="good">Every field the worker needs is there.</p>
        ) : (
          <ul>
            {shown.problems.map((p, i) => (
              <li key={i} className={p.unsure ? "review" : "breaking"}>
                <code>{p.path ? `job.data.${p.path}` : "job"}</code> is <b>{p.actual}</b>
                {p.expected && <>, needs {p.expected}</>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
