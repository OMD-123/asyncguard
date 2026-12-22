import type { GraphNode } from "./graph.ts";
import { Icon } from "./icons.tsx";
import { queueOf, sampleRuns, type Result } from "./project/check.ts";

export const stateLabel = { ok: "Compatible", review: "Review", breaking: "Blocked", pending: "Not checked" };

interface Props {
  node: GraphNode;
  result: Result;
  onPlan: () => void;
  onCode: (file?: string) => void;
}

/** Facts about the selected box, all taken from the scan. */
export function Inspector({ node, result, onPlan, onCode }: Props) {
  const { next, findings, contracts } = result;
  const jobs = contracts.filter((c) => c.queue === node.queue);
  const problems = findings.filter((f) => queueOf(f) === node.queue && f.level !== "safe");
  const count = (list: { queue: string }[]) => list.filter((item) => item.queue === node.queue).length;
  const sent = jobs[0]?.sentAfter ?? jobs[0]?.sentBefore;
  const waiting = jobs.flatMap((c) => sampleRuns(c).waiting);

  return (
    <aside className="inspector" aria-label="Inspector">
      <p className="label">Inspector · selected</p>
      <h3>
        {node.title}
        <span className={`tag ${node.state}`}>{stateLabel[node.state]}</span>
      </h3>
      <dl>
        <dt>queue</dt>
        <dd>{node.queue}</dd>
        <dt>producers</dt>
        <dd>
          {count(next.producers) + count(next.workers) === 0
            ? "none in your change"
            : `${count(next.producers)} · workers ${count(next.workers)}`}
        </dd>
        {sent?.kind === "object" && (
          <>
            <dt>fields</dt>
            <dd>{Object.keys(sent.fields).join(", ") || "none"}</dd>
          </>
        )}
        <dt>findings</dt>
        <dd className={problems.length ? node.state : ""}>{problems.length}</dd>
        {waiting.length > 0 && (
          <>
            <dt>waiting jobs</dt>
            <dd>
              {waiting.filter((j) => j.outcome === "broken").length} of {waiting.length} samples break
            </dd>
          </>
        )}
      </dl>
      <div className="row">
        <button type="button" className="btn" onClick={onPlan}>
          Release plan <Icon name="arrow" size={14} />
        </button>
        <button type="button" className="btn" onClick={() => onCode(node.file)}>
          Code
        </button>
      </div>
    </aside>
  );
}
