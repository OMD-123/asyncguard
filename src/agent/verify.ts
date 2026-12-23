import ts from "typescript";
import type { Finding, Shape } from "../core/types.ts";
import type { Usage, Worker } from "../scan/find.ts";
import { compareUsage } from "../scan/report.ts";
import type { analyse } from "../scan/scan.ts";
import { strictest } from "../scan/shape.ts";
import type { Snapshot } from "../scan/snapshot.ts";

export type Analysis = ReturnType<typeof analyse>;

export interface Versions {
  root: string;
  /** What is running now. */
  deployed: Analysis;
  /** The developer's change. */
  changed: { files: Snapshot; analysis: Analysis };
  /** The developer's change with the proposed fix on top. */
  fixed: { files: Snapshot; analysis: Analysis };
  /** Files the fix touched. */
  edited: string[];
}

/**
 * Everything that is wrong with a proposed fix. An empty list means it passed every check.
 * A fix is not trusted: the checker could be satisfied by undoing the change or by hiding types,
 * so both are checked too.
 */
export function problemsWith({ root, deployed, changed, fixed, edited }: Versions): string[] {
  return [
    ...newTypeErrors(root, changed.analysis, fixed.analysis, edited),
    ...silencing(changed.files, fixed.files, edited),
    ...stillBreaking(deployed.usage, changed.analysis.usage, fixed.analysis.usage),
    ...lostByWorkers(changed.analysis.usage, fixed.analysis.usage),
    ...lostSends(deployed.usage, changed.analysis.usage, fixed.analysis.usage),
  ];
}

function typeErrors(root: string, { program, sources }: Analysis, edited: string[]) {
  const extra = edited.flatMap((file) => program.getSourceFile(`${root}/${file}`) ?? []);
  return [...new Set([...sources, ...extra])].flatMap((source) =>
    [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)].map((diagnostic) => {
      const file = source.fileName.slice(root.length + 1);
      const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, " ").replaceAll(`${root}/`, "");
      const line = source.getLineAndCharacterOfPosition(diagnostic.start ?? 0).line + 1;
      // Lines move when code is edited, so the key leaves the line out. A fix also changes what a queue
      // carries, which would make an old error such as `Property 'close' does not exist on type
      // 'Queue<Old>'` look new, so that is left out too.
      const same = message.replace(/\b(Queue|Worker|Job)<[^']*>/g, "$1");
      return { key: `${file}|${diagnostic.code}|${same}`, text: `Type error at ${file}:${line}: ${message}` };
    }),
  );
}

/** Type errors the fix introduced. Ones the developer already had are not its job. */
function newTypeErrors(root: string, changed: Analysis, fixed: Analysis, edited: string[]): string[] {
  const known = new Map<string, number>();
  for (const { key } of typeErrors(root, changed, edited)) known.set(key, (known.get(key) ?? 0) + 1);

  return typeErrors(root, fixed, edited).flatMap(({ key, text }) => {
    const left = known.get(key) ?? 0;
    if (left > 0) known.set(key, left - 1);
    return left > 0 ? [] : [text];
  });
}

/** The ways of telling the type checker to stop looking. */
function silencers(file: string, text: string): number {
  let found = text.match(/@ts-(ignore|expect-error|nocheck)/g)?.length ?? 0;
  const visit = (node: ts.Node) => {
    const constant = ts.isAsExpression(node) && node.type.getText() === "const";
    if (
      node.kind === ts.SyntaxKind.AnyKeyword ||
      ts.isNonNullExpression(node) ||
      ts.isTypeAssertionExpression(node) ||
      (ts.isAsExpression(node) && !constant)
    ) {
      found++;
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true));
  return found;
}

function silencing(changed: Snapshot, fixed: Snapshot, edited: string[]): string[] {
  return edited.flatMap((file) =>
    silencers(file, fixed.get(file)!) > silencers(file, changed.get(file) ?? "")
      ? [`${file}: the fix silences the type checker (\`any\`, a type assertion, \`!\` or a \`@ts-\` comment).`]
      : [],
  );
}

const key = (finding: Finding) => `${finding.job}|${finding.direction}|${finding.title}`;

/** Breaking changes that are left, and anything new that cannot be confirmed. */
function stillBreaking(deployed: Usage, changed: Usage, fixed: Usage): string[] {
  const reviewed = new Set(compareUsage(deployed, changed).findings.map(key));
  const findings = compareUsage(deployed, fixed)
    .findings.filter((f) => f.level === "breaking" || (f.level === "review" && !reviewed.has(key(f))))
    .map((f) => `Still ${f.level} on ${f.job} (${f.location ?? "no location"}): ${f.title}. ${f.detail}`);
  const unread = fixed.gaps
    .filter((gap) => !changed.gaps.includes(gap))
    .map((gap) => `The checker can no longer read this: ${gap}`);
  return [...findings, ...unread];
}

const join = (path: string, name: string) => (path ? `${path}.${name}` : name);

/**
 * The job data is stored as JSON, so some values never reach a worker as they were written. A fix
 * that reads what really arrives, or a plain value in its place, has lost nothing.
 */
function arrivesAs(wanted: string, kept: Shape): boolean {
  if (wanted === "Date" || wanted === "bigint") {
    return kept.kind === "primitive" && (kept.name === "string" || kept.name === "number");
  }
  return (wanted === "Map" || wanted === "Set") && (kept.kind === "array" || kept.kind === "object");
}

/** What `kept` no longer takes of `wanted`. */
function lost(kept: Shape, wanted: Shape, path = ""): string[] {
  const here = path ? `\`${path}\`` : "the job data";
  // Where the developer's version could not be read, there is nothing to hold the fix to.
  if (wanted.kind === "unknown") return [];
  if (wanted.kind === "union") return wanted.members.flatMap((member) => lost(kept, member, path));
  if (kept.kind === "union") {
    const attempts = kept.members.map((member) => lost(member, wanted, path));
    return attempts.reduce((best, next) => (next.length < best.length ? next : best));
  }
  const refused = [`${here} no longer accepts what the change gives it.`];
  switch (wanted.kind) {
    case "primitive":
      return (kept.kind === "primitive" && kept.name === wanted.name) || arrivesAs(wanted.name, kept) ? [] : refused;
    case "literal":
      return (kept.kind === "literal" && kept.value === wanted.value) ||
        (kept.kind === "primitive" && kept.name === wanted.base)
        ? []
        : [`${here} no longer accepts ${wanted.value}.`];
    case "array":
      return kept.kind === "array" ? lost(kept.element, wanted.element, `${path}[]`) : refused;
    case "object":
      if (kept.kind !== "object") return refused;
      return Object.entries(wanted.fields).flatMap(([name, field]) => {
        const child = join(path, name);
        const same = kept.fields[name];
        return same ? lost(same.shape, field.shape, child) : [`\`${child}\` is gone from the worker's data type.`];
      });
  }
}

const dataOf = (workers: Worker[]) => strictest(workers.flatMap((w) => w.data ?? []));

/** The workers must still understand what the change added, or the fix has only undone it. */
function lostByWorkers(changed: Usage, fixed: Usage): string[] {
  return [...new Set(changed.workers.map((w) => w.queue))].flatMap((queue) => {
    const wanted = changed.workers.filter((w) => w.queue === queue);
    const kept = fixed.workers.filter((w) => w.queue === queue);
    if (kept.length === 0) return [`Queue "${queue}" no longer has a worker, but the change gives it one.`];

    const problems = wanted.some((w) => w.data) ? lost(dataOf(kept), dataOf(wanted)) : [];
    const handled = kept.every((w) => w.handles) ? new Set(kept.flatMap((w) => [...w.handles!])) : undefined;
    for (const name of wanted.flatMap((w) => [...(w.handles ?? [])])) {
      if (handled && !handled.has(name)) problems.push(`\`${name}\` jobs are no longer handled.`);
    }
    return problems.map((problem) => `Queue "${queue}": ${problem}`);
  });
}

/** Removing the code that sends a job would also satisfy the checker. */
function lostSends(deployed: Usage, changed: Usage, fixed: Usage): string[] {
  const names = (usage: Usage) => new Set(usage.producers.map((p) => p.job));
  const [before, wanted, after] = [names(deployed), names(changed), names(fixed)];
  const missing = [...before]
    .filter((name) => name !== "*" && wanted.has(name) && !after.has(name))
    .map((name) => `\`${name}\` jobs are no longer sent.`);
  if (fixed.producers.length < Math.min(deployed.producers.length, changed.producers.length)) {
    missing.push("A place that sends jobs was removed.");
  }
  return missing;
}
