import Anthropic from "@anthropic-ai/sdk";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { createInterface } from "node:readline/promises";
import { styleText } from "node:util";
import type { Parsed } from "../scan/program.ts";
import { compareUsage } from "../scan/report.ts";
import { analyse } from "../scan/scan.ts";
import { locate, readCommit, readWorkingTree, type Snapshot } from "../scan/snapshot.ts";
import { runAgent, type Ask } from "./agent.ts";
import { diff } from "./diff.ts";
import { chooseProvider, connect, describe, loadKey } from "./provider.ts";

export { loadKey };

export interface FixOptions {
  dir: string;
  base: string;
  /** Write the fix without asking. */
  write: boolean;
  /** `claude` or `nemotron`. Left out, the one whose key is set. */
  ai?: string;
  /** Asks a yes or no question. Left out when nobody is there to answer. */
  confirm?: (question: string) => Promise<boolean>;
}

export async function confirmInTerminal(question: string): Promise<boolean> {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await terminal.question(question)).trim());
  } finally {
    terminal.close();
  }
}

/** Text from the model or from code must not be able to control the terminal. */
const printable = (text: string) => text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");

const colourDiff = (patch: string) =>
  printable(patch)
    .split("\n")
    .map((line) => {
      if (/^\+(?!\+\+)/.test(line)) return styleText("green", line);
      return /^-(?!--)/.test(line) ? styleText("red", line) : line;
    })
    .join("\n");

/** Writes the fixed files, but only if nothing changed them while the model was working. */
export function writeFiles(root: string, before: Snapshot, after: Snapshot, files: string[]): void {
  const home = realpathSync(root);
  const writes = files.map((file) => {
    const path = join(root, file);
    const raw = existsSync(path) ? readFileSync(path, "utf8") : undefined;
    if (raw?.replaceAll("\r\n", "\n") !== before.get(file)) {
      throw new Error(`${file} changed while the AI was working, so nothing was written.`);
    }
    // Never write through a link to somewhere outside the repository.
    let parent = dirname(path);
    while (!existsSync(parent)) parent = dirname(parent);
    const real = realpathSync(parent);
    if ((raw !== undefined && lstatSync(path).isSymbolicLink()) || (real !== home && !real.startsWith(home + sep))) {
      throw new Error(`${file} is a link to somewhere else, so nothing was written.`);
    }
    const text = after.get(file)!;
    return { path, text: raw?.includes("\r\n") ? text.replaceAll("\n", "\r\n") : text };
  });
  for (const { path, text } of writes) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
}

/** `asyncguard fix`: returns 0 when there is nothing to fix or the fix passed, and 1 when none did. */
export async function runFix(options: FixOptions, print: (text: string) => void, ask?: Ask): Promise<number> {
  const { root, prefix } = locate(options.dir);
  const parsed: Parsed = new Map();
  const version = (files: Snapshot) => ({ files, analysis: analyse(root, files, prefix, undefined, parsed) });
  const deployed = version(readCommit(root, options.base));
  const changed = version(readWorkingTree(root));
  const report = compareUsage(deployed.analysis.usage, changed.analysis.usage);

  const breaking = report.findings.filter((f) => f.level === "breaking").length;
  if (breaking === 0) {
    print(`Nothing to fix: no breaking change compared with ${options.base}.`);
    if (report.verdict === "review") print("Some things still need your review. Run `asyncguard check` to see them.");
    return 0;
  }

  // A test passes its own model, and then no key is read.
  if (!ask) loadKey(process.cwd());
  const provider = ask ? chooseProvider({}, options.ai) : chooseProvider(process.env, options.ai);
  const who = describe(provider);
  print(`${breaking} breaking ${breaking === 1 ? "change" : "changes"}. Asking ${who.name} (${who.model}) for a fix.`);
  ask ??= connect(provider, process.env);
  let outcome: Awaited<ReturnType<typeof runAgent>>;
  try {
    const log = (line: string) => print(printable(line));
    outcome = await runAgent({ root, prefix, deployed, changed, report, parsed }, ask, log, who.tries, who);
  } catch (error) {
    if (error instanceof Anthropic.CredentialsError) {
      throw new Error(
        "No Claude sign-in was found. Put ANTHROPIC_API_KEY=your-key in a .env file in this folder, or run `ant auth login`.",
      );
    }
    if (error instanceof Anthropic.AuthenticationError) throw new Error("Claude did not accept the key or sign-in.");
    throw error;
  }

  const used = `Used ${outcome.tokens.input} input and ${outcome.tokens.output} output tokens.`;
  if (!outcome.ok) {
    print(["", printable(outcome.reason), ...outcome.problems.slice(0, 10).map((p) => `  - ${printable(p)}`)].join("\n"));
    print(`Your files were not changed. ${used}`);
    return 1;
  }

  print(`\n${printable(outcome.explanation)}\n`);
  print(colourDiff(diff(changed.files, outcome.files, outcome.edited)));
  print("Checked: it compiles, no breaking change is left, and the workers still understand your new data.");
  print("Not checked: whether converted values are right. Read the changes before you deploy.");
  print(used);

  const apply = options.write || (await options.confirm?.("Put these changes in your files? (y/N) ")) === true;
  if (!apply) {
    print("Your files were not changed.");
    return 0;
  }
  writeFiles(root, changed.files, outcome.files, outcome.edited);
  print(`Changed: ${outcome.edited.join(", ")}`);
  return 0;
}
