import { useMemo, useRef } from "react";
import type { Finding } from "../core/types.ts";
import { highlight } from "./highlight.tsx";
import { diffLines } from "./lines.ts";
import { baseName, marks, neighbours, type Files, type Sheet, type Thread } from "./model.ts";

interface Props {
  sheets: Sheet[];
  threads: Thread[];
  before: Files;
  after: Files;
  findings: Finding[];
  onOpen: (file: string) => void;
}

/** Every file side by side, each showing what the change does to it. */
export function Ribbon({ sheets, threads, before, after, findings, onOpen }: Props) {
  const cards = useRef(new Map<string, HTMLElement>());
  const diffs = useMemo(
    () => new Map(sheets.map((s) => [s.file, diffLines(before[s.file] ?? "", after[s.file] ?? "")])),
    [sheets, before, after],
  );

  const show = (file: string) =>
    cards.current.get(file)?.scrollIntoView({ behavior: "smooth", inline: "start", block: "nearest" });

  return (
    <div className="ribbon">
      <nav aria-label="Files in the spread">
        {sheets.map((s, i) => (
          <button key={s.file} type="button" className={s.state} onClick={() => show(s.file)}>
            <small>{String(i + 1).padStart(2, "0")}</small>
            {s.name}
          </button>
        ))}
      </nav>
      <div className="spread">
        {sheets.map((sheet, i) => {
          const marked = marks(after[sheet.file] ?? "", sheet.file, findings, true);
          const links = neighbours(threads, sheet.file);
          return (
            <article
              key={sheet.file}
              className={`page ${sheet.state}`}
              ref={(element) => {
                if (element) cards.current.set(sheet.file, element);
                else cards.current.delete(sheet.file);
              }}
            >
              <header>
                <h3>
                  <small>{String(i + 1).padStart(2, "0")}</small>
                  <button type="button" onClick={() => onOpen(sheet.file)}>
                    {sheet.name}
                  </button>
                </h3>
                <p>{sheet.about}</p>
                <div className="links">
                  {links.map((link) => (
                    <button key={`${link.out}|${link.file}`} type="button" onClick={() => show(link.file)}>
                      {link.out ? `${baseName(link.file)} →` : `← ${baseName(link.file)}`}
                    </button>
                  ))}
                </div>
              </header>
              <pre>
                {diffs.get(sheet.file)!.map((line, n) => (
                  <span
                    key={n}
                    className={`${line.type} ${line.type === "del" ? "" : (marked.get(line.number) ?? "")}`}
                  >
                    <i>{line.type === "del" ? "−" : line.number}</i>
                    {highlight(line.text)}
                    {"\n"}
                  </span>
                ))}
              </pre>
            </article>
          );
        })}
      </div>
    </div>
  );
}
