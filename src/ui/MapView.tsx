import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { layout, NODE_HEIGHT, type GraphNode, type State } from "./graph.ts";
import { Icon } from "./icons.tsx";
import type { Result } from "./project/check.ts";

const legend: [State, string][] = [
  ["ok", "compatible"],
  ["review", "needs review"],
  ["breaking", "incompatible"],
  ["pending", "removed or not found"],
];

interface Props {
  result: Result;
  selected?: GraphNode["id"];
  /** The queue of the job being replayed. Its worker is shown when nothing else is picked. */
  queue?: string;
  zoom: number;
  moving: boolean;
  onSelect: (node: GraphNode) => void;
  inspector: (node: GraphNode | undefined) => ReactNode;
}

export function MapView({ result, selected, queue, zoom, moving, onSelect, inspector }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);

  useLayoutEffect(() => {
    const element = box.current!;
    const measure = () => {
      const style = getComputedStyle(element);
      const inner = element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      if (inner > 0) setWidth(Math.floor(inner));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const graph = useMemo(() => layout(result, width), [result, width]);
  const scale = Math.min(1, width / graph.width) * zoom;
  const node =
    graph.nodes.find((n) => n.id === selected) ??
    graph.nodes.find((n) => n.kind === "worker" && n.queue === queue) ??
    graph.nodes.find((n) => n.kind === "worker");

  return (
    <div className="map">
      <div className="canvas" ref={box}>
        {graph.nodes.length === 0 && <p className="nothing">No BullMQ queues were found in these files.</p>}
        <div style={{ width: graph.width * scale, height: graph.height * scale, margin: "0 auto" }}>
          <div className="plane" style={{ width: graph.width, height: graph.height, transform: `scale(${scale})` }}>
            <svg width={graph.width} height={graph.height} aria-hidden="true">
              {graph.edges.map((edge) => (
                <g key={edge.id} className={`edge ${edge.state}`}>
                  <path d={edge.path} />
                  {moving && edge.state === "ok" && (
                    <circle r="3">
                      <animateMotion dur="2.6s" repeatCount="indefinite" path={edge.path} />
                    </circle>
                  )}
                </g>
              ))}
            </svg>
            {graph.nodes.map((n) => (
              <button
                key={n.id}
                type="button"
                className={`node ${n.state} ${n.removed ? "removed" : ""}`}
                style={{ left: n.x, top: n.y, width: graph.nodeWidth, height: NODE_HEIGHT }}
                aria-pressed={node?.id === n.id}
                onClick={() => onSelect(n)}
              >
                <span className="tile">
                  <Icon name={n.kind} size={16} />
                </span>
                <span className="who">
                  <small>{n.removed ? `${n.kind} · removed` : n.kind}</small>
                  <strong>{n.title}</strong>
                </span>
                <i className="dot" />
                <span className="where">{n.subtitle}</span>
              </button>
            ))}
            {graph.callouts.map((c) => (
              <div key={c.queue} className={`callout ${c.state}`} style={{ left: c.x, top: c.y, width: graph.nodeWidth }}>
                <b>{c.state === "breaking" ? "Broken edge" : "Check this edge"}</b>
                {c.changes.map((change) => (
                  <code key={change.sign + change.text} className={change.sign === "+" ? "add" : ""}>
                    {change.sign} {change.text}
                  </code>
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>

      <ul className="legend">
        {legend.map(([state, label]) => (
          <li key={state} className={state}>
            <i />
            {label}
          </li>
        ))}
      </ul>
      {inspector(node)}
    </div>
  );
}
