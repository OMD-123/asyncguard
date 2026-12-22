import ts from "typescript";
import { replay, type SampleJob } from "../../core/replay.ts";
import type { Finding, Level } from "../../core/types.ts";
import { findUsage, type Usage } from "../../scan/find.ts";
import { compareUsage, type Comparison, type JobContract } from "../../scan/report.ts";
import type { Files } from "./sample.ts";

const ROOT = "/project";

// Just enough of the standard library and of BullMQ for the checker to read job types.
const LIB = `interface Array<T> { length: number; [n: number]: T; }
interface ReadonlyArray<T> { readonly length: number; readonly [n: number]: T; }
interface Boolean {} interface Number {} interface Object {} interface RegExp {} interface IArguments {}
interface Function {} interface CallableFunction {} interface NewableFunction {}
interface String { length: number }
interface Date { getTime(): number }
interface Map<K, V> {} interface Set<T> {}
interface Promise<T> {}`;

const BULLMQ = `declare module "bullmq" {
  export interface Job<T = any> { data: T; name: string }
  export class Queue<T = any> {
    constructor(name: string, options?: unknown);
    add(name: string, data: T, options?: unknown): Promise<Job<T>>;
    addBulk(jobs: { name: string; data: T }[]): Promise<Job<T>[]>;
  }
  export class Worker<T = any> {
    constructor(name: string, processor: (job: Job<T>) => unknown, options?: unknown);
  }
}`;

const options: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  types: [],
  noEmit: true,
};

/** Finds the queues, producers and workers of files held in memory. */
export function read(files: Files): Usage {
  const all = new Map(Object.entries(files).map(([name, text]) => [`${ROOT}/${name}`, text]));
  all.set("/lib.demo.d.ts", LIB);
  all.set("/bullmq.d.ts", BULLMQ);

  const host: ts.CompilerHost = {
    getSourceFile: (name, version) => {
      const text = all.get(name);
      return text === undefined ? undefined : ts.createSourceFile(name, text, version, true);
    },
    getDefaultLibFileName: () => "/lib.demo.d.ts",
    writeFile: () => {},
    getCurrentDirectory: () => ROOT,
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (name) => all.has(name),
    readFile: (name) => all.get(name),
  };

  const names = Object.keys(files).map((name) => `${ROOT}/${name}`);
  const program = ts.createProgram([...names, "/bullmq.d.ts"], options, host);
  const sources = names.flatMap((name) => program.getSourceFile(name) ?? []);
  const usage = findUsage(program.getTypeChecker(), sources, ROOT);

  for (const source of sources) {
    if (program.getSyntacticDiagnostics(source).length > 0) {
      usage.gaps.push(`${source.fileName.slice(ROOT.length + 1)}: has a syntax error.`);
    }
  }
  return usage;
}

export interface Result extends Comparison {
  old: Usage;
  next: Usage;
}

export function check(before: Files, after: Files): Result {
  const old = read(before);
  const next = read(after);
  return { ...compareUsage(old, next), old, next };
}

export type Mode = "waiting" | "new";

/** Sample jobs of one job type, sent across a deploy in either direction. */
export function sampleRuns(contract: JobContract | undefined): Record<Mode, SampleJob[]> {
  if (!contract) return { waiting: [], new: [] };
  const { sentBefore, readBefore, sentAfter, readAfter } = contract;
  return {
    waiting: sentBefore ? replay(sentBefore, readAfter) : [],
    new: sentAfter && readBefore ? replay(sentAfter, readBefore) : [],
  };
}

export const levels: Level[] = ["breaking", "review", "safe"];

export const worst = (findings: Finding[]) => levels.find((level) => findings.some((f) => f.level === level));

/** A finding's job is `queue` or `queue / name`. */
export const queueOf = (finding: Finding) => finding.job.split(" / ")[0]!;

/** `file:line` split into its parts. */
export function place(location: string | undefined): { file: string; line: number } | undefined {
  const match = /^(.*):(\d+)$/.exec(location ?? "");
  return match ? { file: match[1]!, line: Number(match[2]) } : undefined;
}
