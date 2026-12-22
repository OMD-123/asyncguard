import type { Finding, Verdict } from "../core/types.ts";
import { directionLabel } from "../text.ts";
import { Icon } from "./icons.tsx";
import { levels, type Result } from "./project/check.ts";
import { withCode } from "./withCode.tsx";

export const verdicts: Record<Verdict, { title: string; state: "ok" | "review" | "breaking" | "pending" }> = {
  unsafe: { title: "Blocked", state: "breaking" },
  review: { title: "Conditional deployment", state: "review" },
  safe: { title: "Ready to deploy", state: "ok" },
  empty: { title: "Nothing to check", state: "pending" },
};

interface Props {
  result: Result;
  selected?: string;
  onSearch: () => void;
  onFinding: (finding: Finding) => void;
  onEvidence: () => void;
}

/** One square per field of each job, coloured by the worst thing found about it. */
function squares({ contracts, findings }: Result) {
  return contracts.flatMap(({ job, sentBefore, sentAfter, readAfter }) => {
    const names = [sentBefore, sentAfter, readAfter].flatMap((s) => (s?.kind === "object" ? Object.keys(s.fields) : []));
    return [...new Set(names)].map((name) => {
      const about = findings.filter((f) => f.job === job && (f.path === "" || f.path.split(/[.[]/)[0] === name));
      const level = levels.find((l) => about.some((f) => f.level === l));
      return { key: `${job}.${name}`, state: level === "breaking" || level === "review" ? level : "ok" };
    });
  });
}

export function Summary({ result, selected, onSearch, onFinding, onEvidence }: Props) {
  const { jobs, findings, plan, verdict, next } = result;
  const broken = new Set(findings.filter((f) => f.level === "breaking").map((f) => f.job));
  const share = jobs.length ? Math.round((100 * (jobs.length - broken.size)) / jobs.length) : 100;
  const attention = levels.flatMap((level) => (level === "safe" ? [] : findings.filter((f) => f.level === level)));
  const fields = squares(result);
  const counted = (state: string) => fields.filter((f) => f.state === state).length;
  const queues = new Set([...next.producers, ...next.workers].map((item) => item.queue)).size;
  const { title, state } = verdicts[verdict];

  return (
    <aside className="summary" aria-label="Summary">
      <button type="button" className="search" onClick={onSearch}>
        <Icon name="search" size={16} />
        <span>Search findings, views, changes…</span>
        <kbd>Ctrl K</kbd>
      </button>
      <p className="crumbs">
        <span>sample shop / your change</span>
        <span className="local">
          <i className="dot" /> local
        </span>
      </p>

      <section>
        <p className="label">Compatibility</p>
        <p className="score">
          {share}
          <span>%</span>
        </p>
        <p>
          {jobs.length - broken.size} of {jobs.length} job types have no breaking change
        </p>
        <p className="muted">
          {queues} queues · {next.producers.length} producers · {next.workers.length} workers
        </p>
        <div className="strip" aria-hidden="true">
          {fields.map((f) => (
            <i key={f.key} className={f.state} title={f.key} />
          ))}
        </div>
        <p className="caption">
          {counted("ok")} fields fine · {counted("breaking")} breaking · {counted("review")} to review
        </p>
      </section>

      <section>
        <p className="label spread">
          Requires attention <span className={`tag ${attention.length ? state : "ok"}`}>{attention.length}</span>
        </p>
        {attention.length === 0 && <p className="muted">Nothing needs attention.</p>}
        <ol className="attention">
          {attention.map((f, i) => (
            <li key={`${f.job}|${f.direction}|${f.title}`} className={f.level}>
              <button type="button" aria-pressed={selected === f.id} onClick={() => onFinding(f)}>
                <span className="number">{String(i + 1).padStart(2, "0")}</span>
                <span className="what">
                  <strong>{withCode(f.title)}</strong>
                  <small>
                    {f.job} · {directionLabel[f.direction]}
                  </small>
                </span>
                <span className={`tag ${f.level}`}>{f.level === "breaking" ? "Break" : "Check"}</span>
              </button>
            </li>
          ))}
        </ol>
      </section>

      <section className={`gate ${state}`}>
        <h3>{title}</h3>
        <div className="steps" aria-hidden="true">
          {plan.map((step, i) => (
            <i key={step} className={i === 0 ? "now" : ""} />
          ))}
        </div>
        <p>{plan[0] ? withCode(plan[0]) : "Add a queue to get a release plan."}</p>
        {plan.length > 1 && <p className="muted">Step 1 of {plan.length}</p>}
        <button type="button" className="btn primary wide" onClick={onEvidence}>
          Inspect evidence
        </button>
      </section>
    </aside>
  );
}
