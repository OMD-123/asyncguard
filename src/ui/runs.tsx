import type { ReactNode } from "react";
import type { Outcome, Problem, SampleJob } from "../core/replay.ts";
import type { Mode } from "./project/check.ts";

export const modes: Record<Mode, { label: string; worker: string }> = {
  waiting: { label: "Waiting jobs → new worker", worker: "new worker" },
  new: { label: "New jobs → old worker", worker: "old worker" },
};

const outcomes: Record<Outcome, string> = { ok: "Read OK", check: "Check", broken: "Broken" };

/** How far the replay has got with job `index`. */
export function status(job: SampleJob, index: number, tick: number) {
  if (tick > index + 1) return { state: job.outcome, label: outcomes[job.outcome], done: true };
  if (tick === index + 1) return { state: "running", label: "Running", done: false };
  return { state: "queued", label: "Queued", done: false };
}

export function saw(problems: Problem[]) {
  const [first, ...rest] = problems;
  if (!first) return "every field it needs";
  const more = rest.length ? `, +${rest.length} more` : "";
  if (!first.path) return first.actual + more;
  return `${first.path} is ${first.actual === "undefined" ? "missing" : first.actual}${more}`;
}

/** Prints a job as JSON, marking the lines the worker cannot use and the fields it cannot find. */
export function json(data: unknown, problems: Problem[]) {
  const lines: ReactNode[] = [];
  const bad = new Map(problems.map((p) => [p.path, p.unsure ? "check" : "broken"]));

  function print(value: unknown, path: string, indent: string, prefix: string, comma: string) {
    const line = (content: string, mark = bad.get(path)) =>
      lines.push(
        <span key={lines.length} className={mark}>
          {content}
          {"\n"}
        </span>,
      );

    if (typeof value !== "object" || value === null) return line(indent + prefix + JSON.stringify(value) + comma);

    const list = Array.isArray(value);
    const entries = Object.entries(value);
    line(indent + prefix + (list ? "[" : "{"), undefined);
    entries.forEach(([name, child], i) => {
      const childPath = list ? `${path}[]` : path ? `${path}.${name}` : name;
      const last = i === entries.length - 1;
      print(child, childPath, `${indent}  `, list ? "" : `"${name}": `, last ? "" : ",");
    });
    if (!list) {
      for (const p of problems) {
        const cut = p.path.lastIndexOf(".");
        if (p.actual === "undefined" && p.path.slice(0, Math.max(cut, 0)) === path) {
          lines.push(
            <span key={lines.length} className="missing">
              {`${indent}  "${p.path.slice(cut + 1)}": missing\n`}
            </span>,
          );
        }
      }
    }
    line(indent + (list ? "]" : "}") + comma, undefined);
  }

  print(data, "", "", "", "");
  return lines;
}
