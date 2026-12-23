import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EDITABLE, runAgent, type Ask, type Who } from "../agent/agent.ts";
import type { FixInput, FixResult } from "../check-result.ts";
import type { Parsed } from "../scan/program.ts";
import { compareUsage } from "../scan/report.ts";
import { analyse } from "../scan/scan.ts";
import type { Snapshot } from "../scan/snapshot.ts";
import { Refused } from "./github.ts";
import { addBullmqTypes, onlyUnder } from "./inspect.ts";

export type { FixInput };

const MAX_FILES = 60;
export const MAX_FIX_LENGTH = 300_000;

/** The files come from the page, so their names and size are checked before they are used. */
export function checkFixInput({ before, after }: Record<string, unknown>): FixInput {
  let size = 0;
  const files = (value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Refused("Send the files of both versions.");
    const entries = Object.entries(value);
    if (entries.length === 0 || entries.length > MAX_FILES) throw new Refused(`Send 1 to ${MAX_FILES} files.`);
    for (const [name, text] of entries) {
      if (!EDITABLE.test(name) || typeof text !== "string") throw new Refused("Only TypeScript files can be sent.");
      size += text.length;
    }
    return value as Record<string, string>;
  };
  const input = { before: files(before), after: files(after) };
  if (size > MAX_FIX_LENGTH) throw new Refused("These files are too large for an AI fix.");
  return input;
}

/** Runs the agent on files held in memory. Nothing of them is executed, and nothing is changed. */
export async function propose(
  input: FixInput,
  ask: Ask,
  who: Who,
  log: (line: string) => void,
): Promise<FixResult> {
  const temporary = mkdtempSync(join(tmpdir(), "asyncguard-fix-"));
  try {
    const root = temporary.replaceAll("\\", "/");
    addBullmqTypes(root);
    const mayRead = onlyUnder(root);
    const prefix = input.prefix ?? "";
    const parsed: Parsed = new Map();
    const version = (files: Record<string, string>) => {
      const snapshot: Snapshot = new Map(
        Object.entries(files).map(([name, text]) => [name, text.replaceAll("\r\n", "\n")]),
      );
      return { files: snapshot, analysis: analyse(root, snapshot, prefix, mayRead, parsed) };
    };
    const deployed = version(input.before);
    const changed = version(input.after);
    const report = compareUsage(deployed.analysis.usage, changed.analysis.usage);
    if (!report.findings.some((f) => f.level === "breaking")) {
      return { ok: false, reason: "These files have no breaking change to fix.", problems: [], tries: 0 };
    }

    const task = { root, prefix, deployed, changed, report, mayRead, parsed };
    const outcome = await runAgent(task, ask, log, who.tries, who);
    if (!outcome.ok) return { ok: false, reason: outcome.reason, problems: outcome.problems, tries: outcome.tries };
    const files = Object.fromEntries(outcome.edited.map((file) => [file, outcome.files.get(file)!]));
    return { ok: true, explanation: outcome.explanation, files, tries: outcome.tries };
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
