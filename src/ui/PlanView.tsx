import type { Finding } from "../core/types.ts";
import { directionLabel, levelLabel } from "../text.ts";
import { Icon } from "./icons.tsx";
import type { Result } from "./project/check.ts";
import { verdicts } from "./Summary.tsx";
import { withCode } from "./withCode.tsx";

interface Props {
  result: Result;
  copy: string;
  onCopy: () => void;
  onFinding: (finding: Finding) => void;
}

export function PlanView({ result, copy, onCopy, onFinding }: Props) {
  const { plan, findings, notes, verdict } = result;
  const { title, state } = verdicts[verdict];

  return (
    <div className="plan-view">
      <div className="card">
        <p className="label spread">
          Release plan <span className={`tag ${state}`}>{title}</span>
        </p>
        <ol className="timeline">
          {plan.map((step) => (
            <li key={step}>{withCode(step)}</li>
          ))}
        </ol>
        <button type="button" className="btn" onClick={onCopy}>
          <Icon name="copy" size={14} /> {copy}
        </button>
        {notes.length > 0 && (
          <>
            <p className="label gap">Assumed or not checked</p>
            <ul className="notes">
              {notes.map((note) => (
                <li key={note}>{withCode(note)}</li>
              ))}
            </ul>
          </>
        )}
      </div>

      <ul className="evidence">
        {findings.map((f) => (
          <li key={`${f.job}|${f.direction}|${f.title}`} className={`card ${f.level}`}>
            <p className="label spread">
              {f.job} · {directionLabel[f.direction]}
              <span className={`tag ${f.level}`}>{levelLabel[f.level]}</span>
            </p>
            <h3>{withCode(f.title)}</h3>
            <p>{withCode(f.detail)}</p>
            {f.fix && (
              <p>
                <b>Fix:</b> {withCode(f.fix)}
              </p>
            )}
            {f.location && (
              <button type="button" className="link" onClick={() => onFinding(f)}>
                {f.location} <Icon name="arrow" size={13} />
              </button>
            )}
          </li>
        ))}
        {findings.length === 0 && <li className="nothing">No changes to the job data.</li>}
      </ul>
    </div>
  );
}
