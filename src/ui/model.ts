import ts from "typescript";
import type { Finding, Level } from "../core/types.ts";
import { levels, place, queueOf, worst, type Result } from "./project/check.ts";

export type State = "breaking" | "review" | "ok" | "plain";
export type Files = Record<string, string>;

/** One file, drawn as a sheet on the desk. */
export interface Sheet {
  file: string;
  name: string;
  state: State;
  about: string;
  changed: boolean;
  lineCount: number;
  /** A few lines around the most interesting one. */
  excerpt: { number: number; text: string; mark?: Level }[];
  /** Where the sheet starts on the desk, in columns and rows. */
  column: number;
  row: number;
}

/** A line between two sheets: jobs going through a queue, or one file importing another. */
export interface Thread {
  from: string;
  to: string;
  state: State;
  /** The queue. Imports have none. */
  queue?: string;
}

export const baseName = (file: string) => file.split("/").pop()!;

/** The files joined to one file, each named once, with the direction the jobs or types flow. */
export function neighbours(threads: Thread[], file: string) {
  const found = new Map<string, { file: string; out: boolean }>();
  for (const { from, to } of threads) {
    if (from !== file && to !== file) continue;
    const out = from === file;
    const other = out ? to : from;
    found.set(`${out}|${other}`, { file: other, out });
  }
  return [...found.values()];
}

const rank: Record<State, number> = { breaking: 0, review: 1, ok: 2, plain: 3 };
const worse = (a: State, b: State) => (rank[a] <= rank[b] ? a : b);
const stateOf = (level: Level | undefined): State => (level === "breaking" || level === "review" ? level : "ok");

export const queueState = (findings: Finding[], queue: string): State =>
  stateOf(worst(findings.filter((f) => queueOf(f) === queue && f.level !== "safe")));

/** Lines of one file that a finding points at, or that declare or read a field it is about. */
export function marks(text: string, file: string, findings: Finding[], atLocation: boolean) {
  const found = new Map<number, Level>();
  const lines = text.split("\n");
  const mark = (line: number, level: Level) => {
    const current = found.get(line);
    if (!current || levels.indexOf(level) < levels.indexOf(current)) found.set(line, level);
  };

  for (const finding of findings) {
    if (finding.level === "safe") continue;
    const spot = place(finding.location);
    if (atLocation && spot?.file === file) mark(spot.line, finding.level);
    const name = finding.path.split(/[.[]/).pop();
    if (!name || !/^\w+$/.test(name)) continue;
    const uses = new RegExp(`(^\\s*${name}\\??\\s*:|job\\.data\\.${name}\\b)`);
    lines.forEach((line, i) => uses.test(line) && mark(i + 1, finding.level));
  }
  return found;
}

/** The relative imports of a file that are among the files on the desk. */
function imports(file: string, files: Set<string>, text: string): string[] {
  return ts.preProcessFile(text).importedFiles.flatMap(({ fileName }) => {
    if (!fileName.startsWith(".")) return [];
    const parts = file.split("/").slice(0, -1);
    for (const part of fileName.replace(/\.[cm]?js$/, "").split("/")) {
      if (part === "..") parts.pop();
      else if (part !== ".") parts.push(part);
    }
    const path = parts.join("/");
    const found = [path, `${path}.ts`, `${path}.tsx`, `${path}/index.ts`].find((name) => files.has(name));
    return found ? [found] : [];
  });
}

/** Which queues each file sends to and processes, in the versions given. */
function roles(usages: Result["old"][]) {
  const read = (side: "producers" | "workers") => {
    const found = new Map<string, Map<string, number>>();
    for (const item of usages.flatMap((usage): { queue: string; location?: string }[] => usage[side])) {
      const spot = place(item.location);
      if (!spot) continue;
      const queues = found.get(spot.file) ?? new Map<string, number>();
      if (!queues.has(item.queue)) queues.set(item.queue, spot.line);
      found.set(spot.file, queues);
    }
    return found;
  };
  return { sends: read("producers"), receives: read("workers") };
}

const list = (queues: Map<string, number> | undefined) => [...(queues?.keys() ?? [])].join(", ");

export function build(result: Result, before: Files, after: Files): { sheets: Sheet[]; threads: Thread[] } {
  const files = new Set([...Object.keys(after), ...Object.keys(before)]);
  // Lines are drawn for both versions, so that a connection the change breaks stays visible.
  const { sends, receives } = roles([result.next, result.old]);
  const now = roles([result.next]);
  const was = roles([result.old]);
  const threads: Thread[] = [];

  const queues = new Set([...sends.values(), ...receives.values()].flatMap((m) => [...m.keys()]));
  for (const queue of queues) {
    const from = [...sends].filter(([, q]) => q.has(queue)).map(([file]) => file);
    const to = [...receives].filter(([, q]) => q.has(queue)).map(([file]) => file);
    for (const a of from) {
      for (const b of to) {
        if (a !== b && files.has(a) && files.has(b)) {
          threads.push({ from: a, to: b, queue, state: queueState(result.findings, queue) });
        }
      }
    }
  }

  const queued = (file: string) => sends.has(file) || receives.has(file);
  for (const file of files) {
    for (const needed of imports(file, files, after[file] ?? before[file] ?? "")) {
      if (!queued(needed)) threads.push({ from: needed, to: file, state: "plain" });
    }
  }

  // A file sits one column to the right of whatever sends it jobs.
  const column = new Map<string, number>();
  for (let pass = 0; pass < files.size; pass++) {
    for (const { from, to, queue } of threads) {
      if (!queue) continue;
      const next = Math.min((column.get(from) ?? 0) + 1, 6);
      if (next > (column.get(to) ?? 0)) column.set(to, next);
    }
  }

  const sheets = [...files].map((file): Sheet => {
    const text = after[file] ?? before[file] ?? "";
    const lines = text.replace(/\n$/, "").split("\n");
    const marked = marks(text, file, result.findings, true);
    const touched = [...(sends.get(file)?.keys() ?? []), ...(receives.get(file)?.keys() ?? [])];

    let state: State = touched.reduce<State>((s, q) => worse(s, queueState(result.findings, q)), "plain");
    for (const level of marked.values()) state = worse(state, stateOf(level));

    const processes = list((now.receives.get(file) ?? was.receives.get(file)));
    const sendsTo = list((now.sends.get(file) ?? was.sends.get(file)));
    const about = !(file in after)
      ? "Removed by your change"
      : processes && sendsTo
        ? `Processes ${processes}, sends to ${sendsTo}`
        : processes
          ? `Processes ${processes} jobs`
          : sendsTo
            ? `Sends jobs to ${sendsTo}`
            : "Job types and shared code";

    const starts = [...(receives.get(file)?.values() ?? []), ...(sends.get(file)?.values() ?? [])];
    const focus = [...marked.keys()].sort((a, b) => a - b)[0] ?? starts[0] ?? 1;
    const first = Math.max(0, Math.min(focus - 3, lines.length - 6));

    return {
      file,
      name: baseName(file),
      state,
      about,
      changed: before[file] !== after[file],
      lineCount: lines.length,
      excerpt: lines.slice(first, first + 6).map((line, i) => ({
        number: first + i + 1,
        text: line,
        mark: marked.get(first + i + 1),
      })),
      column: queued(file) ? (column.get(file) ?? 0) : -1,
      row: 0,
    };
  });

  const order = (a: Sheet, b: Sheet) => rank[a.state] - rank[b.state] || a.name.localeCompare(b.name);
  const rows = new Map<number, number>();
  for (const sheet of sheets.filter((s) => s.column >= 0).sort(order)) {
    sheet.row = rows.get(sheet.column) ?? 0;
    rows.set(sheet.column, sheet.row + 1);
  }
  // Shared files go on a shelf under the queue files.
  const shelf = Math.max(0, ...rows.values());
  sheets
    .filter((s) => s.column < 0)
    .forEach((sheet, i) => {
      sheet.column = i;
      sheet.row = shelf;
    });

  sheets.sort((a, b) => a.column - b.column || a.row - b.row);
  return { sheets, threads };
}
