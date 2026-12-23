import ts from "typescript";
import type { Report } from "../core/types.ts";
import { findUsage, type Usage } from "./find.ts";
import { loadProgram } from "./program.ts";
import { compareUsage } from "./report.ts";
import { locate, readCommit, readWorkingTree, type Snapshot } from "./snapshot.ts";

export interface ScanReport extends Report {
  /** Assumptions that were made and code that could not be read. */
  notes: string[];
  summary: { base: string; queues: number; producers: number; workers: number };
  /** True when the working files equal the base commit. */
  unchanged: boolean;
}

/** Reads the queues, producers and workers of one version of the code. */
export function analyse(root: string, files: Snapshot, prefix: string, mayRead?: (path: string) => boolean) {
  const { program, sources } = loadProgram(root, files, prefix, mayRead);
  const usage: Usage = findUsage(program.getTypeChecker(), sources, root);
  for (const source of sources) {
    if (program.getSyntacticDiagnostics(source).length > 0) {
      usage.gaps.push(`${source.fileName.slice(root.length + 1)}: has a syntax error.`);
    }
  }
  const imports = sources.some((source) =>
    source.statements.some(
      (s) => ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier) && s.moduleSpecifier.text === "bullmq",
    ),
  );
  if (imports && !program.getSourceFiles().some((s) => s.fileName.includes("/node_modules/bullmq/"))) {
    usage.gaps.push("BullMQ is not installed here, so some queues may be missed. Run `npm install` first.");
  }
  return { usage, program, sources };
}

/** Compares the BullMQ jobs of the working files with those of a base commit. */
export function scan({ dir, base }: { dir: string; base: string }): ScanReport {
  const { root, prefix } = locate(dir);
  const committed = readCommit(root, base);
  const current = readWorkingTree(root);
  const unchanged =
    committed.size === current.size && [...current].every(([file, text]) => committed.get(file) === text);

  const old = analyse(root, committed, prefix).usage;
  const next = analyse(root, current, prefix).usage;
  const { contracts, ...report } = compareUsage(old, next);
  const queues = new Set([old.producers, old.workers, next.producers, next.workers].flat().map((item) => item.queue));

  return {
    ...report,
    errors: [],
    summary: {
      base,
      queues: queues.size,
      producers: next.producers.length,
      workers: next.workers.length,
    },
    unchanged,
  };
}
