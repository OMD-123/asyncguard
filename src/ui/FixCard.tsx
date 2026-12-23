import { useState } from "react";
import { Icon } from "./icons.tsx";
import { diffLines, type Line } from "./lines.ts";
import type { Files } from "./model.ts";
import type { Fix } from "./useFix.ts";
import { withCode } from "./withCode.tsx";

interface Props {
  fix: Fix;
  /** The changed files as they are on screen. */
  after: Files;
  /** Puts files in the editor. Left out for a repository check, which cannot be edited. */
  onApply?: (files: Files) => void;
}

/** The changed lines, with two unchanged ones around each. `null` stands for the lines left out. */
function near(lines: Line[]) {
  const keep = lines.map((_, i) => lines.slice(Math.max(0, i - 2), i + 3).some((line) => line.type !== "same"));
  return lines.flatMap((line, i) => (keep[i] ? [line] : keep[i - 1] ? [null] : []));
}

function Change({ file, before, after, open }: { file: string; before: string; after: string; open: boolean }) {
  const lines = near(diffLines(before.replaceAll("\r\n", "\n"), after));
  return (
    <details className="change" open={open}>
      <summary>{file}</summary>
      <pre>
        {lines.map((line, i) =>
          line ? (
            <span key={i} className={line.type}>
              {line.type === "add" ? "+ " : line.type === "del" ? "- " : "  "}
              {line.text}
              {"\n"}
            </span>
          ) : (
            <span key={i} className="gap">
              {"  …\n"}
            </span>
          ),
        )}
      </pre>
    </details>
  );
}

/** The model's explanation. Models write light Markdown, so lists and code are shown as such. */
function Explanation({ text }: { text: string }) {
  const blocks: { list: boolean; lines: string[] }[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\*\*(.+?)\*\*/g, "$1").replace(/^#+\s*/, "").trim();
    if (!line) continue;
    const content = line.replace(/^(?:[-*•]|\d+\.)\s+/, "");
    const list = content !== line;
    const last = blocks.at(-1);
    if (list && last?.list) last.lines.push(content);
    else blocks.push({ list, lines: [content] });
  }
  return (
    <div className="explanation">
      {blocks.map((block, i) =>
        block.list ? (
          <ul key={i}>
            {block.lines.map((line, j) => (
              <li key={j}>{withCode(line)}</li>
            ))}
          </ul>
        ) : (
          <p key={i}>{withCode(block.lines[0]!)}</p>
        ),
      )}
    </div>
  );
}

/** Asks the server's model for a fix and shows what the checks made of it. */
export function FixCard({ fix, after, onApply }: Props) {
  const { ai, run } = fix;
  const [copy, setCopy] = useState("Copy the new files");
  const who = typeof ai === "object" ? ai : undefined;
  const state = run?.state;
  const result = state?.result;
  const failure = run?.error ?? state?.error;
  const busy = !!run && !failure && !result;
  // The indented lines repeat what the report already says, at length.
  const log = (state?.log ?? []).filter((line) => !line.startsWith(" "));

  const steps = log.length > 0 && (
    <ul className="log">
      {log.map((line, i) => (
        <li key={i}>{line}</li>
      ))}
    </ul>
  );

  async function copyFiles(files: Files) {
    try {
      const text = Object.entries(files).map(([file, code]) => `// ${file}\n${code}`);
      await navigator.clipboard.writeText(text.join("\n"));
      setCopy("Copied");
    } catch {
      setCopy("Copy failed");
    }
  }

  let body;
  if (run?.applied && result?.ok) {
    const { previous } = run.applied;
    body = (
      <>
        <h3>The AI fix is in your editor</h3>
        <button
          type="button"
          className="btn"
          onClick={() => {
            onApply?.(previous);
            fix.forget();
          }}
        >
          <Icon name="reset" size={14} /> Undo
        </button>
        <Explanation text={result.explanation} />
      </>
    );
  } else if (busy) {
    body = (
      <>
        <h3 className="working">{who?.name ?? "The AI"} is working</h3>
        <p>This can take a few minutes. Its fix is checked before you see it.</p>
        {steps}
      </>
    );
  } else if (result?.ok) {
    body = (
      <>
        <h3>The fix passed every check</h3>
        <p className="note">
          Values are not checked, for example rupees sent as paise. Read the change before you deploy it.
        </p>
        {onApply ? (
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              fix.applied(result.files);
              onApply(result.files);
            }}
          >
            Put it in the editor
          </button>
        ) : (
          <button type="button" className="btn primary" onClick={() => copyFiles(result.files)}>
            <Icon name="copy" size={14} /> {copy}
          </button>
        )}
        {Object.entries(result.files).map(([file, code], i) => (
          <Change key={file} file={file} before={after[file] ?? ""} after={code} open={i === 0} />
        ))}
        <Explanation text={result.explanation} />
      </>
    );
  } else if (failure || result) {
    body = (
      <>
        <h3>No fix this time</h3>
        <p>{withCode(failure ?? (result && !result.ok ? result.reason : ""))}</p>
        {result && !result.ok && result.problems.length > 0 && (
          <ul>
            {result.problems.slice(0, 5).map((problem) => (
              <li key={problem}>{withCode(problem)}</li>
            ))}
          </ul>
        )}
        {steps}
        <button type="button" className="btn" onClick={fix.start}>
          Try again
        </button>
      </>
    );
  } else if (ai === "no-server") {
    body = (
      <>
        <h3>Let AI write the fix</h3>
        <p>
          This needs the server. Start it with <code>npm run server</code>.
        </p>
        <button type="button" className="btn" onClick={fix.recheck}>
          Check again
        </button>
      </>
    );
  } else if (ai === "no-key") {
    body = (
      <>
        <h3>Let AI write the fix</h3>
        <p>
          The server has no AI key. Add <code>NVIDIA_API_KEY</code> to its <code>.env</code> file.
        </p>
        <button type="button" className="btn" onClick={fix.recheck}>
          Check again
        </button>
      </>
    );
  } else {
    body = (
      <>
        <h3>Let AI write the fix</h3>
        <p>
          {who
            ? `${who.name} writes it, and AsyncGuard checks it. The files around your queues are sent to ${who.company}.`
            : "Looking for the server…"}
        </p>
        <button type="button" className="btn primary" disabled={!who} onClick={fix.start}>
          Fix with AI
        </button>
      </>
    );
  }

  return (
    <section className="fix-card" aria-live="polite">
      {body}
    </section>
  );
}
