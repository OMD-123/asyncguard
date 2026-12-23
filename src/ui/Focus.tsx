import { useState, type ChangeEvent } from "react";
import type { Finding } from "../core/types.ts";
import { Editor } from "../Editor.tsx";
import { Status } from "./icons.tsx";
import { baseName, marks, neighbours, type Files, type Sheet, type Thread } from "./model.ts";
import { place } from "./project/check.ts";
import { withCode } from "./withCode.tsx";

interface Props {
  sheets: Sheet[];
  threads: Thread[];
  before: Files;
  after: Files;
  findings: Finding[];
  file: string;
  /** `file:line` to scroll to. */
  location?: string;
  onFile: (file: string) => void;
  onFinding: (finding: Finding) => void;
  /** Left out, the files are read only. */
  onEdit?: (side: "before" | "after", file: string, text: string) => void;
}

/** One file at a time, with every other file and every problem a click away. */
export function Focus({ sheets, threads, before, after, findings, file, location, onFile, onFinding, onEdit }: Props) {
  const [side, setSide] = useState<"before" | "after">("after");
  const sheet = sheets.find((s) => s.file === file) ?? sheets[0]!;
  const text = (side === "after" ? after : before)[sheet.file];
  const spot = place(location);
  const links = neighbours(threads, sheet.file);
  const problems = findings.filter((f) => f.level !== "safe");

  async function openFile(event: ChangeEvent<HTMLInputElement>) {
    const picked = event.target.files?.[0];
    if (picked) onEdit?.(side, sheet.file, await picked.text());
    event.target.value = "";
  }

  return (
    <div className="focus">
      <aside>
        <h2>Files</h2>
        <ul>
          {sheets.map((s) => (
            <li key={s.file}>
              <button type="button" aria-current={s.file === sheet.file} onClick={() => onFile(s.file)} title={s.file}>
                <i className={`dot ${s.state}`} />
                <span>{s.name}</span>
                {s.changed && <small>changed</small>}
              </button>
            </li>
          ))}
        </ul>
        {problems.length > 0 && (
          <>
            <h2>Problems</h2>
            <ul className="outline">
              {problems.map((f) => (
                <li key={f.id}>
                  <button type="button" onClick={() => onFinding(f)}>
                    <Status tone={f.level === "breaking" ? "breaking" : "review"} size={15} />
                    <span>{withCode(f.title)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </aside>

      <section className={sheet.state}>
        <header>
          <div>
            <h1>{sheet.name}</h1>
            <p>{sheet.about}</p>
          </div>
          <div className="switch" role="group" aria-label="Version">
            <button type="button" aria-pressed={side === "after"} onClick={() => setSide("after")}>
              Your change
            </button>
            <button type="button" aria-pressed={side === "before"} onClick={() => setSide("before")}>
              Deployed now
            </button>
          </div>
          {onEdit && (
            <label className="btn">
              Open file
              <input type="file" accept=".ts,.tsx" onChange={openFile} />
            </label>
          )}
        </header>

        {text === undefined ? (
          <p className="nothing">This file is not in the {side === "after" ? "changed" : "deployed"} code.</p>
        ) : (
          <Editor
            label={`${sheet.file}, ${side === "after" ? "your change" : "deployed now"}`}
            value={text}
            onChange={onEdit && ((value) => onEdit(side, sheet.file, value))}
            marks={marks(text, sheet.file, findings, side === "after")}
            highlight={side === "after" && spot?.file === sheet.file ? spot.line : undefined}
          />
        )}

        <footer>
          {links.length > 0 ? "Connects to" : "Nothing else connects to this file."}
          {links.map((link) => (
            <button key={`${link.out}|${link.file}`} type="button" className="link" onClick={() => onFile(link.file)}>
              {link.out ? `${baseName(link.file)} →` : `← ${baseName(link.file)}`}
            </button>
          ))}
          <span>{onEdit ? "Edits are checked as you type." : "Read only."}</span>
        </footer>
      </section>
    </div>
  );
}
