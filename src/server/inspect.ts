import { mkdirSync, writeFileSync } from "node:fs";
import { posix } from "node:path";
import ts from "typescript";
import type { CheckResult } from "../check-result.ts";
import type { Usage } from "../scan/find.ts";
import { isSource } from "../scan/program.ts";
import { compareUsage } from "../scan/report.ts";
import { analyse } from "../scan/scan.ts";
import { readCommit, type Snapshot } from "../scan/snapshot.ts";
import { BULLMQ_TYPES } from "../scan/stub.ts";

export interface Inspection {
  /** A Git repository that holds both commits. It can be bare. */
  dir: string;
  base: string;
  head: string;
  /** Only check below this folder of the repository. */
  folder?: string;
}

const MAX_SOURCES = 2500;
const MAX_SHOWN = 40;
const MAX_SHOWN_LENGTH = 60_000;

const slashes = (path: string) => path.replaceAll("\\", "/");

/** Keeps the type checker inside one folder and the TypeScript library, for code that is not trusted. */
export function onlyUnder(root: string) {
  const lib = slashes(posix.dirname(slashes(ts.getDefaultLibFilePath({}))));
  return (path: string) => [root, lib].some((allowed) => path === allowed || path.startsWith(`${allowed}/`));
}

/** Lets the code under test be typed against BullMQ without installing anything it asks for. */
export function addBullmqTypes(root: string) {
  const dir = `${root}/node_modules/bullmq`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/package.json`, '{ "name": "bullmq", "types": "index.d.ts" }');
  writeFileSync(`${dir}/index.d.ts`, BULLMQ_TYPES);
}

/** Relative imports of a file that exist in the snapshot. */
function imports(file: string, snapshot: Snapshot): string[] {
  const text = snapshot.get(file);
  if (text === undefined) return [];
  return ts.preProcessFile(text).importedFiles.flatMap(({ fileName }) => {
    if (!fileName.startsWith(".")) return [];
    const path = posix.join(posix.dirname(file), fileName).replace(/\.[cm]?js$/, "");
    const found = [path, `${path}.ts`, `${path}.tsx`, `${path}/index.ts`].find((name) => snapshot.has(name));
    return found ? [found] : [];
  });
}

/** The files worth showing: those with queues, and what they import. */
function shown(before: Snapshot, after: Snapshot, usages: Usage[], locations: (string | undefined)[]) {
  const core = new Set(
    [...usages.flatMap((u) => [...u.producers, ...u.workers].map((item) => item.location)), ...locations]
      .filter((location): location is string => !!location)
      .map((location) => location.replace(/:\d+$/, "")),
  );
  const names = new Set(core);
  // A Set also visits what is added while it is being read, so imports of imports are found.
  for (const file of names) {
    if (names.size >= MAX_SHOWN) break;
    for (const found of [...imports(file, after), ...imports(file, before)]) names.add(found);
  }

  const pick = (snapshot: Snapshot) =>
    Object.fromEntries(
      [...names]
        .slice(0, MAX_SHOWN)
        .sort()
        .flatMap((name) => {
          const text = snapshot.get(name);
          return text === undefined ? [] : [[name, text.slice(0, MAX_SHOWN_LENGTH)]];
        }),
    );
  return { before: pick(before), after: pick(after) };
}

/** `handles` is a Set, which does not survive JSON, and the screen does not use it. */
const plain = ({ producers, workers, gaps }: Usage): Usage => ({
  producers,
  workers: workers.map(({ handles: _handles, ...worker }) => worker),
  gaps,
});

/** Compares the BullMQ jobs of two commits. None of the repository's code is run. */
export function inspect({ dir, base, head, folder }: Inspection): CheckResult {
  const root = slashes(dir);
  const mayRead = onlyUnder(root);
  addBullmqTypes(root);

  const before = readCommit(root, base);
  const after = readCommit(root, head);
  const prefix = folder ? `${folder.replace(/^\/+|\/+$/g, "")}/` : "";

  const sources = [...after.keys()].filter((file) => file.startsWith(prefix) && isSource(file));
  if (sources.length === 0) throw new Error(`No TypeScript files were found${folder ? ` in ${folder}` : ""}.`);
  if (sources.length > MAX_SOURCES) {
    throw new Error(`${sources.length} TypeScript files is too many for one check. Name the folder that has the queues.`);
  }

  const old = analyse(root, before, prefix, mayRead).usage;
  const next = analyse(root, after, prefix, mayRead).usage;
  const comparison = compareUsage(old, next);
  const all = [old.producers, old.workers, next.producers, next.workers].flat();

  return {
    ...comparison,
    old: plain(old),
    next: plain(next),
    ...shown(before, after, [old, next], comparison.findings.map((f) => f.location)),
    summary: {
      files: sources.length,
      queues: new Set(all.map((item) => item.queue)).size,
      producers: next.producers.length,
      workers: next.workers.length,
    },
  };
}
