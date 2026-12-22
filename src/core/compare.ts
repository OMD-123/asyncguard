import { extract } from "./extract.ts";
import type { Direction, Field, Finding, Level, Report, Shape, Verdict } from "./types.ts";

type IssueKind = "missing" | "maybe-missing" | "type" | "unverified";

interface Issue {
  kind: IssueKind;
  path: string;
  from?: string;
  to?: string;
  reason?: string;
}

export function describe(shape: Shape): string {
  switch (shape.kind) {
    case "primitive":
      return shape.name;
    case "literal":
      return shape.value;
    case "object":
      return "object";
    case "array":
      return `${describe(shape.element)}[]`;
    case "union":
      return shape.members.map(describe).join(" | ");
    case "unknown":
      return "unknown";
  }
}

const join = (path: string, name: string) => (path ? `${path}.${name}` : name);

/** Lists why a value of shape `sent` would not satisfy code that expects `expected`. */
function check(sent: Shape, expected: Shape, path = ""): Issue[] {
  if (sent.kind === "unknown") return [{ kind: "unverified", path, reason: sent.reason }];
  if (expected.kind === "unknown") return [{ kind: "unverified", path, reason: expected.reason }];

  const mismatch: Issue = { kind: "type", path, from: describe(sent), to: describe(expected) };

  // Every value the sender may produce has to be accepted.
  if (sent.kind === "union") {
    const issues = sent.members.flatMap((member) => check(member, expected, path));
    const wrongType = issues.some((i) => i.kind === "type" && i.path === path);
    return wrongType ? [mismatch, ...issues.filter((i) => i.path !== path)] : issues;
  }

  if (expected.kind === "union") {
    const attempts = expected.members.map((member) => check(sent, member, path));
    const clean =
      attempts.find((issues) => issues.length === 0) ??
      attempts.find((issues) => issues.every((i) => i.kind === "unverified"));
    if (clean) return clean;
    const nested = attempts.find((issues) => issues.every((i) => i.path !== path));
    return nested ?? [mismatch];
  }

  switch (expected.kind) {
    case "primitive": {
      const same = sent.kind === "primitive" && sent.name === expected.name;
      const narrower = sent.kind === "literal" && sent.base === expected.name;
      return same || narrower ? [] : [mismatch];
    }
    case "literal":
      return sent.kind === "literal" && sent.value === expected.value ? [] : [mismatch];
    case "array":
      return sent.kind === "array" ? check(sent.element, expected.element, `${path}[]`) : [mismatch];
    case "object": {
      if (sent.kind !== "object") return [mismatch];
      return Object.entries(expected.fields).flatMap(([name, wanted]): Issue[] => {
        const child = join(path, name);
        const given = sent.fields[name];
        if (!given) return wanted.optional ? [] : [{ kind: "missing", path: child }];
        const maybe: Issue[] = given.optional && !wanted.optional ? [{ kind: "maybe-missing", path: child }] : [];
        return [...maybe, ...check(given.shape, wanted.shape, child)];
      });
    }
  }
}

interface Change {
  path: string;
  parent: string;
  name: string;
  field: Field;
}

/** Walks both shapes together and records every field's position and every added or removed field. */
function diff(before: Shape | undefined, after: Shape | undefined, path = "") {
  const added: Change[] = [];
  const removed: Change[] = [];
  const changed: Change[] = [];
  const lines = new Map<string, { before?: number; after?: number }>();

  const walk = (a: Shape | undefined, b: Shape | undefined, at: string) => {
    if (a?.kind === "array" || b?.kind === "array") {
      walk(a?.kind === "array" ? a.element : undefined, b?.kind === "array" ? b.element : undefined, `${at}[]`);
      return;
    }
    const left = a?.kind === "object" ? a.fields : {};
    const right = b?.kind === "object" ? b.fields : {};
    for (const name of new Set([...Object.keys(left), ...Object.keys(right)])) {
      const child = join(at, name);
      const x = left[name];
      const y = right[name];
      lines.set(child, { before: x?.line, after: y?.line });
      if (a && b && x && !y) removed.push({ path: child, parent: at, name, field: x });
      if (a && b && !x && y) added.push({ path: child, parent: at, name, field: y });
      const differs = x && y && (describe(x.shape) !== describe(y.shape) || x.optional !== y.optional);
      if (y && (!x || differs)) changed.push({ path: child, parent: at, name, field: y });
      walk(x?.shape, y?.shape, child);
    }
  };

  walk(before, after, path);
  return { added, removed, changed, lines };
}

interface Rename {
  from: string;
  to: string;
}

/** A removed and an added field with the same type, and no other candidate, is probably a rename. */
function renames(added: Change[], removed: Change[]): Map<string, Rename> {
  const pairs = new Map<string, Rename>();
  const matches = (a: Change, b: Change) =>
    a.parent === b.parent && describe(a.field.shape) === describe(b.field.shape);
  for (const gone of removed) {
    const candidates = added.filter((a) => matches(a, gone));
    const [only] = candidates;
    if (candidates.length === 1 && only && removed.filter((r) => matches(only, r)).length === 1) {
      const rename = { from: gone.path, to: only.path };
      pairs.set(only.path, rename);
      pairs.set(gone.path, rename);
    }
  }
  return pairs;
}

/** Types that change meaning when BullMQ stores the job data as JSON. */
function serialisationWarning(shape: Shape): { level: Level; detail: string } | undefined {
  if (shape.kind === "array") return serialisationWarning(shape.element);
  if (shape.kind === "union") return shape.members.map(serialisationWarning).find(Boolean);
  if (shape.kind !== "primitive") return undefined;
  switch (shape.name) {
    case "Date":
      return { level: "review", detail: "Job data is stored as JSON, so the worker receives a string, not a Date." };
    case "Map":
    case "Set":
      return { level: "breaking", detail: `Job data is stored as JSON, so a ${shape.name} arrives as an empty object.` };
    case "bigint":
      return { level: "breaking", detail: "JSON cannot store a bigint, so adding the job throws an error." };
    case "function":
      return { level: "breaking", detail: "JSON cannot store functions, so the worker never receives it." };
    default:
      return undefined;
  }
}

export type Draft = Omit<Finding, "id">;

function toFinding(job: string, issue: Issue, direction: Direction, rename?: Rename): Draft {
  const waiting = direction === "waiting-jobs" || direction === "both";
  const field = issue.path ? `\`${issue.path}\`` : "The job data";
  const base = { job, path: issue.path, direction };

  if (issue.kind === "unverified") {
    return {
      ...base,
      level: "review",
      title: `${field} cannot be checked`,
      detail: issue.reason ?? "The type could not be read.",
      fix: "Give it a concrete type, or check this field by hand.",
    };
  }

  if (direction === "same-release") {
    const agree = {
      ...base,
      level: "breaking" as const,
      detail: "The producer and the worker in your change do not agree, so new jobs would fail.",
    };
    return issue.kind === "type"
      ? {
          ...agree,
          title: `New producers and the new worker disagree on ${field}`,
          detail: `${agree.detail} Sent: ${issue.from}. Expected: ${issue.to}.`,
          fix: "Change the producer or the worker so both use the same type.",
        }
      : {
          ...agree,
          title: `The new worker needs ${field}, but new producers ${issue.kind === "missing" ? "do not send" : "may leave out"} it`,
          fix: "Send the field from every producer, or make it optional in the worker.",
        };
  }

  if (issue.kind === "missing" || issue.kind === "maybe-missing") {
    const sometimes = issue.kind === "maybe-missing";
    const renameNote = rename
      ? ` It looks like \`${rename.from}\` was renamed to \`${rename.to}\`. If the unit or meaning changed too, types cannot show that, so convert the value yourself.`
      : "";
    return waiting
      ? {
          ...base,
          level: "breaking",
          title: sometimes
            ? `${field} is now required, but some waiting jobs do not have it`
            : `New worker needs ${field}, but waiting jobs do not have it`,
          detail: `Jobs already in the queue were created by the old code.${renameNote}`,
          fix: `Make ${field} optional in the new worker and give it a fallback for old jobs.`,
        }
      : {
          ...base,
          level: "breaking",
          title: sometimes
            ? `New jobs may leave out ${field}, but old workers need it`
            : `Old workers need ${field}, but new jobs do not send it`,
          detail: `During a rollout, an old worker can pick up a new job.${renameNote}`,
          fix: "Deploy every worker before any producer, or keep sending the field for one release.",
        };
  }

  return waiting
    ? {
        ...base,
        level: "breaking",
        title: `${field} changed type`,
        detail: `Waiting jobs hold ${issue.from}. The new worker expects ${issue.to}.`,
        fix: "Accept both types in the new worker until the old jobs are gone.",
      }
    : {
        ...base,
        level: "breaking",
        title: `Old workers cannot read the new ${field}`,
        detail: `New jobs send ${issue.from}. Old workers expect ${issue.to}.`,
        fix: "Deploy every worker before any producer sends the new value.",
      };
}

/** The data on both ends of one job, before and after a change. */
export interface Contract {
  /** What the old producers put in the queue. Missing when the job did not exist. */
  sentBefore?: Shape;
  /** What the old worker expects. */
  readBefore: Shape;
  /** What the new producers send. Missing when nothing sends the job any more. */
  sentAfter?: Shape;
  /** What the new worker expects. */
  readAfter: Shape;
  /** The worker is not in the scanned code, so what it reads is only assumed. */
  externalWorker?: boolean;
}

const key = (issue: Issue) => `${issue.kind}:${issue.path}`;

export function compareContract(job: string, contract: Contract): Draft[] {
  const { sentBefore, readBefore, sentAfter, readAfter } = contract;
  // Without old data every field counts as changed, so queue-unsafe types are still reported.
  const data = sentAfter ? diff(sentBefore, sentAfter) : undefined;
  const read = diff(readBefore, readAfter);
  const paired = new Map([
    ...renames(read.added, read.removed),
    ...(data ? renames(data.added, data.removed) : []),
  ]);
  const lines = data?.lines ?? read.lines;

  const baseline = sentBefore ? check(sentBefore, readBefore) : [];
  const known = new Set(baseline.filter((i) => i.kind !== "unverified").map(key));
  const fresh = (issues: Issue[]) => issues.filter((i) => i.kind !== "unverified" && !known.has(key(i)));

  const waiting = sentBefore ? check(sentBefore, readAfter) : [];
  const toOld = sentAfter ? check(sentAfter, readBefore) : [];
  const together = sentAfter && !contract.externalWorker ? check(sentAfter, readAfter) : [];
  const sameKeys = new Set(fresh(together).map(key));

  const unverified = new Map(
    [...waiting, ...toOld, ...together].filter((i) => i.kind === "unverified").map((i) => [key(i), i]),
  );

  const report = (issues: Issue[], direction: Direction) =>
    issues.map((issue) => toFinding(job, issue, direction, paired.get(issue.path)));

  const drafts: Draft[] = [
    ...report(fresh(together), "same-release"),
    ...report(fresh(waiting), "waiting-jobs"),
    ...report(
      fresh(toOld).filter((i) => !sameKeys.has(key(i))),
      "new-jobs",
    ),
    ...report([...unverified.values()], "both"),
  ];

  const reported = new Set(drafts.map((d) => d.path));

  for (const issue of together) {
    if (issue.kind === "unverified" || !known.has(key(issue)) || reported.has(issue.path)) continue;
    reported.add(issue.path);
    drafts.push({
      job,
      path: issue.path,
      direction: "both",
      level: "review",
      title: `Producer and worker already disagreed on \`${issue.path || "the job data"}\``,
      detail: "This was true before your change, so it is not counted as breaking.",
      fix: "Fix it separately if it is a real bug.",
    });
  }

  const stillRead = new Set(read.lines.keys());
  for (const gone of data?.removed ?? []) {
    const ignored = read.removed.some((r) => r.path === gone.path) || !stillRead.has(gone.path);
    if (reported.has(gone.path) || !ignored) continue;
    drafts.push({
      job,
      path: gone.path,
      direction: "waiting-jobs",
      level: "review",
      title: `\`${gone.path}\` was removed`,
      detail: "Waiting jobs still carry this value, and the new worker will ignore it.",
      fix: "Check that nothing still depends on the value.",
    });
  }

  for (const extra of data?.added ?? []) {
    if (!extra.field.optional || reported.has(extra.path)) continue;
    drafts.push({
      job,
      path: extra.path,
      direction: "both",
      level: "safe",
      title: `\`${extra.path}\` is a new optional field`,
      detail: "Waiting jobs work without it, and old workers ignore it.",
    });
  }

  for (const change of data?.changed ?? []) {
    const warning = serialisationWarning(change.field.shape);
    if (!warning) continue;
    drafts.push({
      job,
      path: change.path,
      direction: "both",
      level: warning.level,
      title: `\`${change.path}\` does not survive the queue as written`,
      detail: warning.detail,
      fix: "Send a plain string or number and convert it in the worker.",
    });
  }

  return drafts.map((d) => {
    const unconfirmed = contract.externalWorker && d.direction === "new-jobs" && d.level === "breaking";
    return {
      ...d,
      ...(unconfirmed && {
        level: "review" as const,
        detail: "The worker is not in this repository. This breaks if it still expects what was sent before.",
        fix: "Check the worker, and update it first if it needs to change.",
      }),
      beforeLine: lines.get(d.path)?.before,
      afterLine: lines.get(d.path)?.after,
    };
  });
}

function rolloutPlan(findings: Finding[], jobs: string[]): string[] {
  if (jobs.length === 0) return [];
  const breaking = findings.filter((f) => f.level === "breaking");
  const queued = breaking.filter((f) => f.direction === "waiting-jobs" || f.direction === "both");
  const removedJobs = [...new Set(queued.filter((f) => f.path === "").map((f) => `\`${f.job}\``))];
  const steps: string[] = [];

  if (breaking.some((f) => f.direction === "same-release")) {
    steps.push("Fix first: the new producers and the new worker do not agree.");
  }
  if (removedJobs.length > 0) {
    steps.push(`Keep the old handler for ${removedJobs.join(", ")} until no job of that type is left.`);
  }
  if (queued.some((f) => f.path !== "")) {
    steps.push(
      "Release 1: change only the worker so that it accepts both the old and the new data.",
      "Deploy every worker. Leave the producers as they are.",
      "Release 2: deploy the producers that send the new data.",
      "Wait until no old job is left. Check waiting, delayed, repeating and failed jobs.",
      "Release 3: remove support for the old data.",
    );
  } else if (breaking.some((f) => f.direction === "new-jobs")) {
    steps.push(
      "Deploy every worker first. The new worker already accepts waiting jobs.",
      "Confirm that no old worker is still running.",
      "Then deploy the producers.",
    );
  } else if (breaking.length === 0) {
    if (findings.some((f) => f.level === "review")) {
      steps.push("Check each item marked Review.", "Deploy the workers before the producers.");
    } else {
      steps.push("No breaking change was found. Deploy as usual.");
    }
  }
  return steps;
}

const order: Record<Level, number> = { breaking: 0, review: 1, safe: 2 };

/** Sorts the findings and derives the verdict and release plan from them. */
export function conclude(jobs: string[], drafts: Draft[]) {
  const findings = drafts
    .sort((a, b) => order[a.level] - order[b.level])
    .map((draft, index) => ({ ...draft, id: `f${index}` }));

  let verdict: Verdict = "safe";
  if (jobs.length === 0) verdict = "empty";
  else if (findings.some((f) => f.level === "breaking")) verdict = "unsafe";
  else if (findings.some((f) => f.level === "review")) verdict = "review";

  return { verdict, findings, plan: rolloutPlan(findings, jobs) };
}

/** Compares the job data types before and after a change. */
export function compare(beforeSource: string, afterSource: string): Report {
  const before = extract(beforeSource);
  const after = extract(afterSource);
  const errors = [
    ...before.errors.map((e) => ({ ...e, side: "before" as const })),
    ...after.errors.map((e) => ({ ...e, side: "after" as const })),
  ];
  if (errors.length > 0) return { verdict: "empty", jobs: [], findings: [], plan: [], errors };

  const referenced = new Set([...before.referenced, ...after.referenced]);
  const jobs = [...new Set([...before.declarations.keys(), ...after.declarations.keys()])].filter(
    (name) => !referenced.has(name) || name.endsWith("Job"),
  );

  const drafts = jobs.flatMap((job): Draft[] => {
    const old = before.declarations.get(job);
    const next = after.declarations.get(job);
    if (old && next) {
      // Pasted types are shared, so each side reads exactly what it sends.
      return compareContract(job, {
        sentBefore: old.shape,
        readBefore: old.shape,
        sentAfter: next.shape,
        readAfter: next.shape,
      });
    }
    if (old) {
      return [
        {
          job,
          path: "",
          direction: "waiting-jobs",
          level: "breaking",
          title: `\`${job}\` was removed or renamed`,
          detail: "Jobs of this type that are still waiting would have no handler.",
          fix: "Keep the old handler until those jobs are processed.",
          beforeLine: old.line,
        },
      ];
    }
    return [
      {
        job,
        path: "",
        direction: "new-jobs",
        level: "review",
        title: `\`${job}\` is a new job`,
        detail: "Old workers do not know how to handle it.",
        fix: "Deploy its worker before anything sends it.",
        afterLine: next?.line,
      },
    ];
  });

  return { jobs, errors, ...conclude(jobs, drafts) };
}
