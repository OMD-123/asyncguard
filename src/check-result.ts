import type { Usage } from "./scan/find.ts";
import type { Comparison } from "./scan/report.ts";

/** Everything the screen needs about one check of two versions of a repository. */
export interface CheckResult extends Comparison {
  old: Usage;
  next: Usage;
  /** The files around the queues, as they were and as they are now. */
  before: Record<string, string>;
  after: Record<string, string>;
  summary: { files: number; queues: number; producers: number; workers: number };
  /** Kept when something breaks, so that the page can ask for a fix by naming the check. */
  forFix?: FixInput;
}

/** What an AI fix is made from. */
export interface FixInput {
  /** The files around the queues, in full, as deployed and as changed. */
  before: Record<string, string>;
  after: Record<string, string>;
  /** The folder that was checked, such as "services/api/". */
  prefix?: string;
}

export type CheckStatus = "queued" | "running" | "done" | "failed";

/** A check as it is stored and listed. */
export interface CheckSummary {
  id: string;
  /** `owner/repository` */
  repo: string;
  /** What was compared, such as "pull request 12". */
  label: string;
  status: CheckStatus;
  /** What is happening while the check runs. */
  stage?: string;
  verdict?: Comparison["verdict"];
  error?: string;
  createdAt: string;
}

export interface CheckRecord extends CheckSummary {
  result?: CheckResult;
}

/** The model that writes fixes, when the server has a key for one. */
export interface AiInfo {
  name: string;
  /** Who receives the code. */
  company: string;
}

export type FixResult =
  | { ok: true; explanation: string; files: Record<string, string>; tries: number }
  | { ok: false; reason: string; problems: string[]; tries: number };

/** One run of the fix agent, as the page follows it. */
export interface FixState {
  id: string;
  status: CheckStatus;
  log: string[];
  result?: FixResult;
  error?: string;
}

export interface CheckRequest {
  /** A GitHub repository or pull request address. */
  source: string;
  base?: string;
  head?: string;
  folder?: string;
}
