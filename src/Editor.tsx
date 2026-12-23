import { useEffect, useMemo, useRef, useState } from "react";
import type { Level } from "./core/types.ts";
import { levelLabel } from "./text.ts";
import { highlight as colour } from "./ui/highlight.tsx";

const LINE_HEIGHT = 21;
const TOP = 10;

interface Props {
  label: string;
  value: string;
  /** Left out, the text cannot be changed. */
  onChange?: (value: string) => void;
  marks: Map<number, Level>;
  /** A line to scroll to and point out. */
  highlight?: number;
}

/** A small code editor: a coloured copy of the text lies under a see-through text box. */
export function Editor({ label, value, onChange, marks, highlight }: Props) {
  const area = useRef<HTMLTextAreaElement>(null);
  const [scroll, setScroll] = useState({ top: 0, left: 0 });
  const coloured = useMemo(() => colour(value), [value]);
  const count = Math.max(value.split("\n").length, 1);

  useEffect(() => {
    const element = area.current;
    if (!element) return;
    const top = ((highlight ?? 1) - 1) * LINE_HEIGHT;
    element.scrollTop = Math.max(top - 3 * LINE_HEIGHT, 0);
    element.scrollLeft = 0;
  }, [highlight, label]);

  return (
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
          ref={area}
          aria-label={label}
          value={value}
          wrap="off"
          spellCheck={false}
          readOnly={!onChange}
          onChange={(e) => onChange?.(e.target.value)}
          onScroll={(e) => setScroll({ top: e.currentTarget.scrollTop, left: e.currentTarget.scrollLeft })}
        />
      </div>
    </div>
  );
}
