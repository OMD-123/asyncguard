import { describe } from "./compare.ts";
import type { Shape } from "./types.ts";

export type Outcome = "ok" | "check" | "broken";

export interface Problem {
  /** Field path such as `items[].price`. Empty for the whole job. */
  path: string;
  actual: string;
  expected: string;
  /** The worker may cope. A person has to look. */
  unsure: boolean;
}

export interface SampleJob {
  id: number;
  data: unknown;
  outcome: Outcome;
  problems: Problem[];
}

const join = (path: string, name: string) => (path ? `${path}.${name}` : name);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Reads a job the way a worker would and lists what does not match its types. */
export function validate(value: unknown, expected: Shape, path = ""): Problem[] {
  const actual = value === undefined ? "undefined" : JSON.stringify(value);
  const wrong = (unsure = false): Problem[] => [{ path, actual, expected: describe(expected), unsure }];

  switch (expected.kind) {
    case "unknown":
      return wrong(true);
    case "literal":
      return String(JSON.stringify(value)) === expected.value ? [] : wrong();
    case "primitive":
      if (expected.name === "null") return value === null ? [] : wrong();
      // JSON turns a Date into text. Some code copes with that, much does not.
      if (expected.name === "Date") return wrong(typeof value === "string");
      return typeof value === expected.name ? [] : wrong();
    case "array":
      return Array.isArray(value) ? value.flatMap((item) => validate(item, expected.element, `${path}[]`)) : wrong();
    case "union": {
      const attempts = expected.members.map((member) => validate(value, member, path));
      const match = attempts.find((a) => a.length === 0) ?? attempts.find((a) => a.every((p) => p.unsure));
      return match ?? attempts.find((a) => a.every((p) => p.path !== path)) ?? wrong();
    }
    case "object":
      if (!isRecord(value)) return wrong();
      return Object.entries(expected.fields).flatMap(([name, field]): Problem[] => {
        const child = join(path, name);
        if (value[name] !== undefined) return validate(value[name], field.shape, child);
        return field.optional
          ? []
          : [{ path: child, actual: "undefined", expected: describe(field.shape), unsure: false }];
      });
  }
}

function text(name: string, n: number): string {
  if (/email|^to$/i.test(name)) return "asha@example.com";
  if (/(^|[a-z])(Id|ID)$|^id$/.test(name)) return `${name.slice(0, -2).slice(0, 3) || "job"}_${n}`;
  if (/(At|Date|Time)$/.test(name)) return "2026-12-22T09:30:00.000Z";
  if (name === "sku") return `SKU-${n % 100}`;
  return `${name || "value"} ${n % 100}`;
}

function number(name: string): number {
  if (/amount|price|total/i.test(name)) return 499;
  return /count|quantity|qty/i.test(name) ? 2 : 1;
}

/**
 * Builds data that code of shape `sent` could put in a queue. With `worst` set, it picks the values
 * the receiver is least ready for, and leaves out fields the sender is allowed to leave out.
 */
function sample(sent: Shape, expected: Shape | undefined, name: string, n: number, worst: boolean): unknown {
  switch (sent.kind) {
    case "unknown":
      return "…";
    case "literal":
      return JSON.parse(sent.value);
    case "primitive":
      switch (sent.name) {
        case "string":
          return text(name, n);
        case "number":
          return number(name);
        case "boolean":
          return true;
        case "Date":
          return "2026-12-22T09:30:00.000Z";
        case "null":
          return null;
        case "Map":
        case "Set":
          return {};
        case "bigint":
          return "(cannot be stored)";
        default:
          return undefined;
      }
    case "union": {
      const options = sent.members.map((member) => sample(member, expected, name, n, worst));
      const fits = (value: unknown) => !!expected && validate(value, expected).length === 0;
      return options.find((value) => fits(value) !== worst) ?? options[0];
    }
    case "array": {
      const element = expected?.kind === "array" ? expected.element : undefined;
      return [sample(sent.element, element, name, n, worst)];
    }
    case "object": {
      const fields = expected?.kind === "object" ? expected.fields : {};
      return Object.fromEntries(
        Object.entries(sent.fields)
          .filter(([, field]) => !(worst && field.optional))
          .map(([key, field]) => [key, sample(field.shape, fields[key]?.shape, key, n, worst)])
          .filter(([, value]) => value !== undefined),
      );
    }
  }
}

/** Sample jobs made by one version of the code and read by another. */
export function replay(sender: Shape, receiver: Shape | undefined, count = 4): SampleJob[] {
  return Array.from({ length: count }, (_, i) => {
    const id = 1041 + i;
    const data = sample(sender, receiver, "", id, i % 2 === 1);
    const problems = receiver
      ? validate(data, receiver)
      : [{ path: "", actual: "no handler for this job", expected: "", unsure: false }];
    const outcome: Outcome = problems.some((p) => !p.unsure) ? "broken" : problems.length ? "check" : "ok";
    return { id, data, outcome, problems };
  });
}
