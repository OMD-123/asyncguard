import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import type { Level, ParseError } from "./core/types.ts";
import { levelLabel } from "./text.ts";
import { highlight as colour } from "./ui/highlight.tsx";

const LINE_HEIGHT = 21;
const TOP = 8;

interface Props {
  side: "before" | "after";
  file: string;
  hint: string;
  value: string;
  onChange: (value: string) => void;
  marks: Map<number, Level>;
  highlight?: number;
  errors: ParseError[];
}

export function Editor({ side, file, hint, value, onChange, marks, highlight, errors }: Props) {
  const area = useRef<HTMLTextAreaElement>(null);
  const [scroll, setScroll] = useState({ top: 0, left: 0 });
  const coloured = useMemo(() => colour(value), [value]);
  const count = Math.max(value.split("\n").length, 1);
  const id = `editor-${side}`;

  useEffect(() => {
    const element = area.current;
    if (!element || !highlight) return;
    const top = (highlight - 1) * LINE_HEIGHT;
    if (top < element.scrollTop || top > element.scrollTop + element.clientHeight - 2 * LINE_HEIGHT) {
      element.scrollTop = Math.max(top - 2 * LINE_HEIGHT, 0);
    }
  }, [highlight]);

  async function openFile(event: ChangeEvent<HTMLInputElement>) {
    const picked = event.target.files?.[0];
    if (picked) onChange(await picked.text());
    event.target.value = "";
  }

  return (
    <section className="editor">
      <header>
        <label htmlFor={id}>
          {file} <span>{hint}</span>
        </label>
        <label className="file">
          Open file
          <input id={`file-${side}`} type="file" accept=".ts,.tsx" onChange={openFile} />
        </label>
      </header>
      <div className="code">
        <div className="gutter" aria-hidden="true">
          <div style={{ transform: `translateY(${-scroll.top}px)` }}>
            {Array.from({ length: count }, (_, i) => (
              <div key={i} className={marks.get(i + 1)}>
                {i + 1}
              </div>
            ))}
          </div>
        </div>
        <div className="input">
          {[...marks]
            .filter(([, level]) => level !== "safe")
            .map(([line, level]) => (
              <div key={line} className={`band ${level}`} style={{ top: TOP + (line - 1) * LINE_HEIGHT - scroll.top }}>
                <i>{levelLabel[level]}</i>
              </div>
            ))}
          {highlight && <div className="stripe" style={{ top: TOP + (highlight - 1) * LINE_HEIGHT - scroll.top }} />}
          <pre aria-hidden="true" style={{ transform: `translate(${-scroll.left}px, ${-scroll.top}px)` }}>
            {coloured}
          </pre>
          <textarea
            id={id}
            ref={area}
            value={value}
            wrap="off"
            spellCheck={false}
            placeholder={"interface OrderJob {\n  orderId: string;\n}"}
            onChange={(e) => onChange(e.target.value)}
            onScroll={(e) => setScroll({ top: e.currentTarget.scrollTop, left: e.currentTarget.scrollLeft })}
          />
        </div>
      </div>
      {errors.length > 0 && (
        <p className="error" role="alert">
          Line {errors[0]!.line}: {errors[0]!.message}
        </p>
      )}
    </section>
  );
}
