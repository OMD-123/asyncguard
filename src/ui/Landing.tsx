import { useMemo } from "react";
import { Icon } from "./icons.tsx";
import { check, queueOf, worst } from "./project/check.ts";
import { deployed, scenarios } from "./project/sample.ts";
import { answers } from "./words.ts";

const about: Record<string, string> = {
  rename: "`amount` becomes `amountInPaise` while jobs made by the old code are still waiting.",
  value: "A new export format that workers still running the old code cannot read.",
  queue: "A queue gets a new name, and the jobs already in the old one are forgotten.",
  safe: "A new optional field. Old and new code can both read every job.",
};

/** Each sample change with the queues it affects, worked out by the real checker. */
function useSamples() {
  return useMemo(
    () =>
      scenarios.map((scenario) => {
        const result = check(deployed, scenario.files);
        const queues = ["orders", "receipts", "reports"].map((queue) => ({
          queue,
          state: worst(result.findings.filter((f) => queueOf(f) === queue && f.level !== "safe")) ?? "ok",
        }));
        const changed = Object.keys(deployed).filter((name) => deployed[name] !== scenario.files[name]).length;
        return { ...scenario, verdict: result.verdict, queues, changed };
      }),
    [],
  );
}

interface Props {
  onSample: (id: string) => void;
  onNew: () => void;
  onGitHub: () => void;
}

export function Landing({ onSample, onNew, onGitHub }: Props) {
  const samples = useSamples();

  return (
    <main className="landing">
      <div className="hero">
        <div>
          <h1>Change your jobs without breaking the queue.</h1>
          <p>
            Jobs that are waiting were made by your old code. AsyncGuard reads both versions of a BullMQ project and
            shows which jobs your new code can no longer read.
          </p>
          <div className="actions">
            <button type="button" className="btn primary large" onClick={() => onSample("rename")}>
              Open the sample shop <Icon name="arrow" size={16} />
            </button>
            <button type="button" className="btn large" onClick={onNew}>
              <Icon name="plus" size={16} /> Check a GitHub repo
            </button>
          </div>
        </div>

        <figure className="preview" aria-label="A waiting job has amount, but the new worker asks for amountInPaise">
          <svg viewBox="0 0 520 320" aria-hidden="true">
            <path className="ok" d="M190,66 C240,66 232,140 286,140" />
            <path className="breaking" d="M190,240 C240,240 232,178 286,178" />
          </svg>
          <div className="mini a">
            <b>orders-api.ts</b>
            <small>Sends jobs</small>
            <pre>
              <span className="t-type">orders</span>.add(<span className="t-str">"charge"</span>, {"{"}
              {"\n"}  amountInPaise{"\n"}
              {"}"})
            </pre>
          </div>
          <div className="mini b">
            <b>Waiting job #1041</b>
            <small>Made by your old code</small>
            <pre>
              orderId: <span className="t-str">"ord_1041"</span>
              {"\n"}amount: <span className="t-num">499</span>
            </pre>
          </div>
          <div className="mini c">
            <b>payment-worker.ts</b>
            <small>Your new code</small>
            <pre>
              <span className="t-key">await</span> charge({"\n"}
              {"  "}job.data.customerId,{"\n"}
              <mark>{"  "}job.data.amountInPaise</mark>
              {"\n"});
            </pre>
            <p>This job has no amountInPaise, so it fails.</p>
          </div>
        </figure>
      </div>

      <section>
        <div className="heading">
          <h2>Sample changes</h2>
          <span>Checked in your browser</span>
        </div>
        <div className="samples">
          {samples.map((sample) => (
            <button key={sample.id} type="button" onClick={() => onSample(sample.id)}>
              <span className="art" aria-hidden="true">
                {sample.queues.map((q) => (
                  <span key={q.queue} className={`thread ${q.state}`}>
                    <i />
                    <b>{q.queue}</b>
                    <i />
                  </span>
                ))}
              </span>
              <span className="body">
                <strong>{sample.label}</strong>
                <small>
                  {Object.keys(deployed).length} files, {sample.changed} changed
                </small>
                <span>{about[sample.id]!.replaceAll("`", "")}</span>
                <em className={answers[sample.verdict].state}>{answers[sample.verdict].title}</em>
              </span>
            </button>
          ))}
        </div>
      </section>

      <section className="views">
        <article>
          <small>01</small>
          <h3>Canvas</h3>
          <p>See every file as a sheet on a desk, joined by the queues its jobs go through.</p>
        </article>
        <article>
          <small>02</small>
          <h3>Ribbon</h3>
          <p>Read the whole change side by side, with added and removed lines in place.</p>
        </article>
        <article>
          <small>03</small>
          <h3>Focus</h3>
          <p>Open one file, edit it, and watch the answer change as you type.</p>
        </article>
      </section>

      <footer>
        <span>AsyncGuard, deploy safety for BullMQ jobs</span>
        <button type="button" className="link" onClick={onGitHub}>
          Run it on every pull request
        </button>
        <span className="keys">
          <kbd>Ctrl K</kbd> commands <kbd>1 2 3</kbd> switch views <kbd>Ctrl B</kbd> report
        </span>
      </footer>
    </main>
  );
}
