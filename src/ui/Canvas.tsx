import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { highlight } from "./highlight.tsx";
import { Icon } from "./icons.tsx";
import type { Sheet, Thread } from "./model.ts";

const WIDTH = 288;
const HEIGHT = 226;
const GAP_X = 104;
const GAP_Y = 40;

interface Point {
  x: number;
  y: number;
}

interface View extends Point {
  scale: number;
}

const arranged = (sheets: Sheet[]) =>
  Object.fromEntries(
    sheets.map((s) => [s.file, { x: s.column * (WIDTH + GAP_X), y: s.row * (HEIGHT + GAP_Y) }]),
  ) as Record<string, Point>;

/** A curve from one sheet to another: sideways between columns, up or down within one. */
function curve(a: Point, b: Point, shift: number) {
  if (b.x >= a.x + WIDTH || a.x >= b.x + WIDTH) {
    const right = b.x > a.x;
    const start = { x: a.x + (right ? WIDTH : 0), y: a.y + 54 + shift };
    const end = { x: b.x + (right ? 0 : WIDTH), y: b.y + 54 + shift };
    const bend = Math.max(40, Math.abs(end.x - start.x) / 2) * (right ? 1 : -1);
    return {
      d: `M${start.x},${start.y} C${start.x + bend},${start.y} ${end.x - bend},${end.y} ${end.x},${end.y}`,
      middle: { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 },
    };
  }
  const down = b.y > a.y;
  const start = { x: a.x + WIDTH / 2 + shift * 3, y: a.y + (down ? HEIGHT : 0) };
  const end = { x: b.x + WIDTH / 2 + shift * 3, y: b.y + (down ? 0 : HEIGHT) };
  const bend = down ? 60 : -60;
  return {
    d: `M${start.x},${start.y} C${start.x},${start.y + bend} ${end.x},${end.y - bend} ${end.x},${end.y}`,
    middle: { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 },
  };
}

const clamp = (scale: number) => Math.min(1.6, Math.max(0.3, scale));

interface Props {
  sheets: Sheet[];
  threads: Thread[];
  onOpen: (file: string) => void;
}

/** Files as sheets on a desk, joined by the queues their jobs go through. */
export function Canvas({ sheets, threads, onOpen }: Props) {
  const desk = useRef<HTMLDivElement>(null);
  const [places, setPlaces] = useState(() => arranged(sheets));
  const [view, setView] = useState<View>({ x: 40, y: 40, scale: 1 });
  const [size, setSize] = useState({ width: 0, height: 0 });
  // The desk is laid out again only when other files are on it, not on every edit.
  const layout = sheets.map((s) => `${s.file}:${s.column}`).join("|");

  const at = (file: string) => places[file] ?? { x: 0, y: 0 };

  function bounds(positions: Record<string, Point>) {
    const all = sheets.map((s) => positions[s.file] ?? { x: 0, y: 0 });
    const left = Math.min(...all.map((p) => p.x));
    const top = Math.min(...all.map((p) => p.y));
    return {
      left,
      top,
      width: Math.max(...all.map((p) => p.x + WIDTH)) - left,
      height: Math.max(...all.map((p) => p.y + HEIGHT)) - top,
    };
  }

  function fit(positions = places) {
    const element = desk.current;
    if (!element || sheets.length === 0) return;
    const { left, top, width, height } = bounds(positions);
    const room = { width: element.clientWidth - 64, height: element.clientHeight - 128 };
    const scale = clamp(Math.min(room.width / width, room.height / height, 1));
    setView({
      scale,
      // Too much to fit even at the smallest size: show the start, not the empty middle.
      x: Math.max(32, (element.clientWidth - width * scale) / 2) - left * scale,
      y: Math.max(28, (element.clientHeight - 64 - height * scale) / 2) - top * scale,
    });
  }

  function arrange() {
    const next = arranged(sheets);
    setPlaces(next);
    fit(next);
  }

  useLayoutEffect(arrange, [layout]);

  useEffect(() => {
    const element = desk.current!;
    const watch = new ResizeObserver(() => setSize({ width: element.clientWidth, height: element.clientHeight }));
    watch.observe(element);
    return () => watch.disconnect();
  }, []);

  // Added by hand, because React's wheel listener cannot stop the page from scrolling.
  useEffect(() => {
    const element = desk.current!;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      if (!event.ctrlKey && !event.metaKey) {
        setView((v) => ({ ...v, x: v.x - event.deltaX, y: v.y - event.deltaY }));
        return;
      }
      const box = element.getBoundingClientRect();
      zoom(Math.exp(-event.deltaY / 300), { x: event.clientX - box.left, y: event.clientY - box.top });
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, []);

  /** Zooms so that the point under the cursor stays where it is. */
  function zoom(factor: number, around?: Point) {
    const element = desk.current!;
    const centre = around ?? { x: element.clientWidth / 2, y: element.clientHeight / 2 };
    setView((v) => {
      const scale = clamp(v.scale * factor);
      const ratio = scale / v.scale;
      return { scale, x: centre.x - (centre.x - v.x) * ratio, y: centre.y - (centre.y - v.y) * ratio };
    });
  }

  function drag(event: ReactPointerEvent, move: (dx: number, dy: number) => void) {
    if (event.button !== 0) return;
    event.stopPropagation();
    const start = { x: event.clientX, y: event.clientY };
    const moved = (e: PointerEvent) => move(e.clientX - start.x, e.clientY - start.y);
    const done = () => {
      window.removeEventListener("pointermove", moved);
      window.removeEventListener("pointerup", done);
    };
    window.addEventListener("pointermove", moved);
    window.addEventListener("pointerup", done);
  }

  const pan = (event: ReactPointerEvent) => {
    const from = view;
    drag(event, (dx, dy) => setView({ ...from, x: from.x + dx, y: from.y + dy }));
  };

  const move = (file: string) => (event: ReactPointerEvent) => {
    const from = at(file);
    drag(event, (dx, dy) =>
      setPlaces((all) => ({ ...all, [file]: { x: from.x + dx / view.scale, y: from.y + dy / view.scale } })),
    );
  };

  const map = sheets.length ? bounds(places) : { left: 0, top: 0, width: 1, height: 1 };
  const mapScale = Math.min(168 / map.width, 96 / map.height);

  return (
    <div className="desk" ref={desk} onPointerDown={pan} style={{ backgroundPosition: `${view.x}px ${view.y}px` }}>
      <div className="world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}>
        <svg className="threads" aria-hidden="true">
          {threads.map((t, i) => {
            // Two queues between the same sheets run side by side.
            const lane = threads.slice(0, i).filter((o) => o.from === t.from && o.to === t.to).length;
            const { d, middle } = curve(at(t.from), at(t.to), lane * 26);
            const label = t.queue ? t.queue.length * 7.2 + 22 : 0;
            return (
              <g key={`${t.from}|${t.to}|${t.queue}`} className={`${t.state} ${t.queue ? "queue" : "import"}`}>
                <path d={d} />
                {t.queue && (
                  <>
                    <rect x={middle.x - label / 2} y={middle.y - 11} width={label} height={22} rx={11} />
                    <text x={middle.x} y={middle.y + 4}>
                      {t.queue}
                    </text>
                  </>
                )}
              </g>
            );
          })}
        </svg>

        {sheets.map((sheet) => (
          <article
            key={sheet.file}
            className={`sheet ${sheet.state}`}
            style={{ transform: `translate(${at(sheet.file).x}px, ${at(sheet.file).y}px)`, width: WIDTH, height: HEIGHT }}
            onPointerDown={move(sheet.file)}
            onDoubleClick={() => onOpen(sheet.file)}
          >
            <header>
              <h3 title={sheet.file}>{sheet.name}</h3>
              {sheet.changed && <span className="tag">changed</span>}
              <button
                type="button"
                className="icon"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => onOpen(sheet.file)}
                aria-label={`Open ${sheet.name}`}
              >
                <Icon name="open" size={14} />
              </button>
            </header>
            <p>{sheet.about}</p>
            <pre>
              {sheet.excerpt.map((line) => (
                <span key={line.number} className={line.mark}>
                  <i>{line.number}</i>
                  {highlight(line.text)}
                  {"\n"}
                </span>
              ))}
            </pre>
          </article>
        ))}
      </div>

      <div className="desk-tools" onPointerDown={(e) => e.stopPropagation()}>
        <button type="button" className="icon" onClick={() => zoom(1 / 1.2)} aria-label="Zoom out">
          <Icon name="minus" size={15} />
        </button>
        <output>{Math.round(view.scale * 100)}%</output>
        <button type="button" className="icon" onClick={() => zoom(1.2)} aria-label="Zoom in">
          <Icon name="plus" size={15} />
        </button>
        <hr />
        <button type="button" onClick={() => fit()}>
          <Icon name="fit" size={15} /> Fit
        </button>
        <button type="button" onClick={arrange}>
          <Icon name="grid" size={15} /> Arrange
        </button>
      </div>

      <svg
        className="minimap"
        width={184}
        height={112}
        aria-label="Overview. Click to move there."
        onPointerDown={(e) => {
          e.stopPropagation();
          const box = e.currentTarget.getBoundingClientRect();
          const x = (e.clientX - box.left - 8) / mapScale + map.left;
          const y = (e.clientY - box.top - 8) / mapScale + map.top;
          setView((v) => ({ ...v, x: size.width / 2 - x * v.scale, y: size.height / 2 - y * v.scale }));
        }}
      >
        <g transform={`translate(8 8) scale(${mapScale}) translate(${-map.left} ${-map.top})`}>
          {sheets.map((s) => (
            <rect key={s.file} className={s.state} x={at(s.file).x} y={at(s.file).y} width={WIDTH} height={HEIGHT} rx={14} />
          ))}
          <rect
            className="window"
            x={-view.x / view.scale}
            y={-view.y / view.scale}
            width={size.width / view.scale}
            height={size.height / view.scale}
          />
        </g>
      </svg>
    </div>
  );
}
