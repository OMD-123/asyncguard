import type { ComponentProps, ReactNode } from "react";
import type { Finding } from "../core/types.ts";
import { Icon, Status } from "./icons.tsx";
import { JobPicture } from "./JobPicture.tsx";
import { JobsView } from "./JobsView.tsx";
import { levels, type Result } from "./project/check.ts";
import { withCode } from "./withCode.tsx";
import { answers, explain } from "./words.ts";

export type Tab = "report" | "replay";

interface Props {
  tab: Tab;
  onTab: (tab: Tab) => void;
  onClose: () => void;
  result: Result;
  onFinding: (finding: Finding) => void;
  copy: string;
  onCopy: () => void;
  replay: ComponentProps<typeof JobsView>;
  /** The AI fix, when there is something to fix. */
  fix?: ReactNode;
}

/** The answer beside the code: what would go wrong, how to fix it, and sample jobs running. */
export function Panel({ tab, onTab, onClose, result, onFinding, copy, onCopy, replay, fix }: Props) {
  const { title, state } = answers[result.verdict];
  const problems = levels.flatMap((level) => (level === "safe" ? [] : result.findings.filter((f) => f.level === level)));

  return (
    <aside className="side-panel" aria-label="Report">
      <header>
        <div className="switch" role="group" aria-label="Panel">
          <button type="button" aria-pressed={tab === "report"} onClick={() => onTab("report")}>
            Report
          </button>
          <button type="button" aria-pressed={tab === "replay"} onClick={() => onTab("replay")}>
            Replay jobs
          </button>
        </div>
        <button type="button" className="icon" onClick={onClose} aria-label="Close the panel">
          <Icon name="cross" size={16} />
        </button>
      </header>

      {tab === "replay" ? (
        <div className="scroll">
          <JobsView {...replay} />
        </div>
      ) : (
        <div className="scroll">
          <div className={`verdict ${state}`} aria-live="polite">
            <Status tone={state} size={30} />
            <div>
              <h2>{title}</h2>
              <p>{explain(result)}</p>
            </div>
          </div>

          {fix}

          <JobPicture result={result} />

          {problems.length > 0 && (
            <section>
              <h3>What would go wrong</h3>
              <div className="problems">
                {problems.map((f) => (
                  <details key={`${f.job}|${f.direction}|${f.title}`}>
                    <summary>
                      <Status tone={f.level === "breaking" ? "breaking" : "review"} size={16} />
                      <span>{withCode(f.title)}</span>
                    </summary>
                    <p>{withCode(f.detail)}</p>
                    {f.fix && (
                      <p>
                        <b>Fix:</b> {withCode(f.fix)}
                      </p>
                    )}
                    <button type="button" className="link" onClick={() => onFinding(f)}>
                      Show me the line
                    </button>
                  </details>
                ))}
              </div>
            </section>
          )}

          {problems.length > 0 && (
            <section>
              <h3>How to fix it</h3>
              <ol className="steps">
                {result.plan.map((step) => (
                  <li key={step}>{withCode(step)}</li>
                ))}
              </ol>
            </section>
          )}

          <button type="button" className="btn" onClick={onCopy}>
            <Icon name="copy" size={14} /> {copy}
          </button>

          {result.notes.length > 0 && (
            <details className="notes">
              <summary>What was assumed or not checked</summary>
              <ul>
                {result.notes.map((note) => (
                  <li key={note}>{withCode(note)}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </aside>
  );
}
