import { useState } from "react";
import workflow from "../../examples/asyncguard.yml?raw";

/** The example workflow itself, so the screen can never show a different one. */
export function GitHubView() {
  const [copy, setCopy] = useState<"Copy" | "Copied" | "Copy failed">("Copy");

  async function copyWorkflow() {
    try {
      await navigator.clipboard.writeText(workflow);
      setCopy("Copied");
    } catch {
      setCopy("Copy failed");
    }
  }

  return (
    <div className="github-view">
      <ul className="card facts">
        <li>
          <b>Marks the lines</b> that break, right in the pull request.
        </li>
        <li>
          <b>Keeps one comment</b> with the findings and the release plan.
        </li>
        <li>
          <b>Fails the check</b> when the change is unsafe, so it can block the merge.
        </li>
        <li>
          <b>Reads your types</b> and runs none of your code.
        </li>
      </ul>

      <figure className="card snippet">
        <figcaption>
          <span>.github/workflows/asyncguard.yml</span>
          <button type="button" className="btn small" onClick={copyWorkflow}>
            {copy}
          </button>
        </figcaption>
        <pre>
          {workflow.split("\n").map((line, i) => (
            <span key={i}>
              {colour(line)}
              {"\n"}
            </span>
          ))}
        </pre>
      </figure>
    </div>
  );
}

function colour(line: string) {
  if (line.trimStart().startsWith("#")) return <span className="t-com">{line}</span>;
  const match = /^(\s*(?:- )?)([\w.-]+:)(.*)$/.exec(line);
  if (!match) return line;
  const [, indent, name, value] = match;
  const [set, note] = value!.split(/(?= #)/);
  return (
    <>
      {indent}
      <span className="t-key">{name}</span>
      <span className="t-str">{set}</span>
      {note && <span className="t-com">{note}</span>}
    </>
  );
}
