import { describe } from "../core/compare.ts";
import type { Finding } from "../core/types.ts";
import type { JobContract } from "../scan/report.ts";
import { place, queueOf, worst, type Result } from "./project/check.ts";

export type State = "ok" | "review" | "breaking" | "pending";
export type Kind = "producer" | "queue" | "worker";

export interface GraphNode {
  id: string;
  kind: Kind;
  queue: string;
  title: string;
  subtitle: string;
  file?: string;
  state: State;
  /** Only in the deployed code. */
  removed: boolean;
  x: number;
  y: number;
}

export interface Edge {
  id: string;
  state: State;
  path: string;
}

export interface Change {
  sign: "+" | "−" | "~";
  text: string;
}

export interface Callout {
  queue: string;
  state: State;
  changes: Change[];
  x: number;
  y: number;
}

export interface Graph {
  nodes: GraphNode[];
  edges: Edge[];
  callouts: Callout[];
  width: number;
  height: number;
  nodeWidth: number;
}

export const NODE_HEIGHT = 78;
const rank: Record<State, number> = { breaking: 0, review: 1, pending: 2, ok: 3 };

export const stateOf = (findings: Finding[]): State => {
  const level = worst(findings.filter((f) => f.level !== "safe"));
  return level === "breaking" || level === "review" ? level : "ok";
};

/** `payment-worker.ts` reads as "Payment Worker". */
export const nameOf = (file: string) =>
  file
    .replace(/^.*\//, "")
    .replace(/\.[cm]?tsx?$/, "")
    .split(/[-_.]/)
    .map((word) => (word === "api" ? "API" : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(" ");

/** The fields that differ between what was sent and what is sent now. */
export function changesOf(contracts: JobContract[]): Change[] {
  const found = new Map<string, Change>();
  for (const { sentBefore, sentAfter, readAfter } of contracts) {
    if (sentBefore && !sentAfter && !readAfter) {
      found.set("worker", { sign: "−", text: "worker for this queue" });
    }
    if (sentBefore?.kind !== "object" || sentAfter?.kind !== "object") continue;
    for (const [name, field] of Object.entries(sentBefore.fields)) {
      const now = sentAfter.fields[name];
      if (!now) found.set(`−${name}`, { sign: "−", text: name });
      else if (describe(field.shape) !== describe(now.shape) || field.optional !== now.optional) {
        found.set(`~${name}`, { sign: "~", text: `${name}: ${describe(now.shape)}` });
      }
    }
    for (const [name, field] of Object.entries(sentAfter.fields)) {
      if (!(name in sentBefore.fields)) {
        found.set(`+${name}`, { sign: "+", text: `${name}${field.optional ? "?" : ""}: ${describe(field.shape)}` });
      }
    }
  }
  return [...found.values()].slice(0, 4);
}

/** One entry per file, with the deployed-only ones marked as removed. */
function filesOf(before: { queue: string; location: string }[], after: typeof before, queue: string) {
  const at = (list: typeof before) => list.filter((item) => item.queue === queue);
  const found = new Map<string, { line: number; removed: boolean }>();
  for (const [list, removed] of [[at(after), false], [at(before), true]] as const) {
    for (const item of list) {
      const spot = place(item.location)!;
      if (!found.has(spot.file)) found.set(spot.file, { line: spot.line, removed });
    }
  }
  return [...found];
}

/** Places producers, queues and workers in three columns, or in one when space is narrow. */
export function layout(result: Result, available: number): Graph {
  const { old, next, findings, contracts } = result;
  const stacked = available < 500;
  const nodeWidth = stacked ? Math.min(Math.max(available, 240), 320) : Math.min(Math.max((available - 88) / 3, 164), 216);
  const gap = stacked ? 34 : Math.min(Math.max((available - 3 * nodeWidth) / 2, 36), 150);
  const width = stacked ? nodeWidth : 3 * nodeWidth + 2 * gap;

  const all = [old.producers, old.workers, next.producers, next.workers].flat();
  const queues = [...new Set(all.map((item) => item.queue))];
  const of = (queue: string) => findings.filter((f) => queueOf(f) === queue);
  queues.sort((a, b) => rank[stateOf(of(a))] - rank[stateOf(of(b))] || a.localeCompare(b));

  const graph: Graph = { nodes: [], edges: [], callouts: [], width, height: 0, nodeWidth };
  let top = 0;

  for (const queue of queues) {
    const list = of(queue);
    // Old workers meet new jobs on the way in. New workers meet waiting jobs on the way out.
    const into = stateOf(list.filter((f) => f.direction === "new-jobs" || f.direction === "same-release"));
    const out = stateOf(list.filter((f) => f.direction !== "new-jobs"));
    const state = stateOf(list);

    const producers = filesOf(old.producers, next.producers, queue);
    const workers = filesOf(old.workers, next.workers, queue);
    const jobs = contracts.filter((c) => c.queue === queue);
    const jobNames = jobs.map((c) => c.job.split(" / ")[1]).filter(Boolean);

    const node = (kind: Kind, key: string, extra: Omit<GraphNode, "id" | "kind" | "queue" | "x" | "y">) => {
      const item: GraphNode = { ...extra, id: `${kind}:${queue}:${key}`, kind, queue, x: 0, y: 0 };
      graph.nodes.push(item);
      return item;
    };
    const service = (kind: "producer" | "worker", [file, spot]: (typeof producers)[number], edge: State) =>
      node(kind, file, {
        title: nameOf(file),
        subtitle: `${file}:${spot.line}`,
        file,
        state: edge,
        removed: spot.removed,
      });

    const left = producers.map((entry) => service("producer", entry, into));
    const middle = node("queue", queue, {
      title: queue,
      subtitle: jobNames.length ? `job: ${jobNames.join(", ")}` : "BullMQ queue",
      state,
      removed: ![...next.producers, ...next.workers].some((item) => item.queue === queue),
    });
    const right = workers.map((entry) => service("worker", entry, out));
    if (right.length === 0) {
      right.push(node("worker", "none", { title: "No worker found", subtitle: "not in these files", state: "pending", removed: false }));
    }

    const changes = state === "ok" ? [] : changesOf(jobs);
    const calloutHeight = changes.length ? 34 + changes.length * 19 : 0;
    let bottom: number;

    if (stacked) {
      let y = top;
      for (const item of [...left, middle, ...right]) {
        Object.assign(item, { x: 0, y });
        y += NODE_HEIGHT + gap;
      }
      bottom = y - gap;
    } else {
      const rows = Math.max(left.length, right.length, 1);
      const height = rows * NODE_HEIGHT + (rows - 1) * 16;
      const column = (items: GraphNode[], x: number) => {
        const used = items.length * NODE_HEIGHT + (items.length - 1) * 16;
        items.forEach((item, i) => Object.assign(item, { x, y: top + (height - used) / 2 + i * (NODE_HEIGHT + 16) }));
      };
      column(left, 0);
      column([middle], nodeWidth + gap);
      column(right, 2 * (nodeWidth + gap));
      bottom = top + height;
    }

    const link = (from: GraphNode, to: GraphNode, edge: State) => {
      const [x1, y1, x2, y2] = stacked
        ? [from.x + nodeWidth / 2, from.y + NODE_HEIGHT, to.x + nodeWidth / 2, to.y]
        : [from.x + nodeWidth, from.y + NODE_HEIGHT / 2, to.x, to.y + NODE_HEIGHT / 2];
      const curve = stacked
        ? `M${x1} ${y1}C${x1} ${(y1 + y2) / 2} ${x2} ${(y1 + y2) / 2} ${x2} ${y2}`
        : `M${x1} ${y1}C${(x1 + x2) / 2} ${y1} ${(x1 + x2) / 2} ${y2} ${x2} ${y2}`;
      graph.edges.push({ id: `${from.id}>${to.id}`, state: edge, path: curve });
    };
    // A producer that your change removes sends nothing, so its line is not called healthy.
    for (const from of left) link(from, middle, from.removed && into === "ok" ? "pending" : into);
    for (const to of right) link(middle, to, to.state === "pending" ? "pending" : out);

    if (changes.length) {
      const x = stacked ? 0 : 2 * (nodeWidth + gap);
      graph.callouts.push({ queue, state, changes, x, y: bottom + 8 });
      bottom += calloutHeight + 8;
    }
    top = bottom + 26;
  }

  graph.height = Math.max(top - 26, 0);
  return graph;
}
