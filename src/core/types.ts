export type Shape =
  | { kind: "primitive"; name: string }
  | { kind: "literal"; value: string; base: "string" | "number" | "boolean" }
  | { kind: "object"; fields: Record<string, Field> }
  | { kind: "array"; element: Shape }
  | { kind: "union"; members: Shape[] }
  | { kind: "unknown"; reason: string };

export interface Field {
  shape: Shape;
  optional: boolean;
  line: number;
}

export interface Declaration {
  name: string;
  shape: Shape;
  line: number;
}

export interface ParseError {
  line: number;
  message: string;
}

export interface Extraction {
  declarations: Map<string, Declaration>;
  /** Types used inside another type. They are helpers, not jobs. */
  referenced: Set<string>;
  errors: ParseError[];
}

export type Level = "breaking" | "review" | "safe";

/**
 * Which pairing fails: jobs already queued meeting new workers, new jobs meeting old workers,
 * or new producers and new workers that do not agree with each other.
 */
export type Direction = "waiting-jobs" | "new-jobs" | "same-release" | "both";

export interface Finding {
  id: string;
  level: Level;
  direction: Direction;
  job: string;
  path: string;
  title: string;
  detail: string;
  fix?: string;
  beforeLine?: number;
  afterLine?: number;
  /** `file:line`, set when a repository was scanned. */
  location?: string;
}

export type Verdict = "safe" | "unsafe" | "review" | "empty";

export interface Report {
  verdict: Verdict;
  jobs: string[];
  findings: Finding[];
  plan: string[];
  errors: (ParseError & { side: "before" | "after" })[];
}
