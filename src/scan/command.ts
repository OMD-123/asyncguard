import { resolve } from "node:path";
import { parseArgs, styleText } from "node:util";
import type { Level } from "../core/types.ts";
import { directionLabel, inline, levelLabel, toMarkdown, verdictText } from "../text.ts";
import { scan, type ScanReport } from "./scan.ts";
import { locate, refExists } from "./snapshot.ts";

const help = `AsyncGuard: does your change break BullMQ jobs that are already queued?

Usage
  asyncguard check [options]
  asyncguard fix [options]     Ask an AI for a fix, and check it

Options
  --base <ref>      Git ref that is deployed now (default: main or master)
  --dir <path>      Folder to check (default: current folder)
  --format <type>   check: text, markdown or json (default: text)
  --strict          check: also fail when something needs review
  --write           fix: change your files without asking
  --ai <name>       fix: claude or nemotron (default: the one whose key is set)
  -h, --help        Show this help

fix sends the source files around your queues to Anthropic (claude) or NVIDIA (nemotron), and each run
counts against your account. It needs ANTHROPIC_API_KEY or NVIDIA_API_KEY (also read from a .env file
here). Claude also works with \`ant auth login\`.

Exit code
  0  no breaking change found, or the fix passed every check
  1  unsafe to deploy (with --strict, also needs review), or no fix passed
  2  the command could not run`;

const colour: Record<Level, "red" | "yellow" | "green"> = { breaking: "red", review: "yellow", safe: "green" };

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function title(report: ScanReport): string {
  return report.verdict === "empty" ? "No BullMQ jobs found" : verdictText[report.verdict].title;
}

function asText(report: ScanReport): string {
  const { summary } = report;
  const level = report.findings[0]?.level;
  const out = [
    styleText("bold", `AsyncGuard: ${styleText(level ? colour[level] : "green", title(report))}`),
    `Compared your files with ${summary.base}: ${count(summary.queues, "queue")}, ` +
      `${summary.producers === 1 ? "1 place that sends jobs" : `${summary.producers} places that send jobs`}, ${count(summary.workers, "worker")}.`,
  ];
  if (report.unchanged) out.push("Your files are the same as the base.");

  for (const f of report.findings) {
    out.push("", `${styleText(colour[f.level], levelLabel[f.level].toUpperCase())}  ${f.job}  ${f.location ?? ""}`.trimEnd());
    out.push(`  ${f.title}`);
    out.push(`  ${directionLabel[f.direction]}. ${f.detail}`);
    if (f.fix) out.push(`  Fix: ${f.fix}`);
  }

  if (report.plan.length > 0) {
    out.push("", "Release plan", ...report.plan.map((step, i) => `  ${i + 1}. ${step}`));
  }
  if (report.notes.length > 0) {
    out.push("", "Assumed or not checked", ...report.notes.map((note) => `  - ${note}`));
  }
  return out.join("\n");
}

export function asMarkdown(report: ScanReport): string {
  if (report.verdict === "empty") return `## AsyncGuard: ${title(report)}\n`;
  const notes = report.notes.length
    ? ["", "### Assumed or not checked", ...report.notes.map((note) => `- ${inline(note)}`), ""]
    : [];
  return toMarkdown(report) + notes.join("\n");
}

function defaultBase(root: string): string {
  const found = ["main", "master", "origin/main", "origin/master"].find((ref) => refExists(root, ref));
  if (!found) throw new Error("No main or master branch was found. Pass the deployed ref with --base.");
  return found;
}

const message = (error: unknown) => `asyncguard: ${error instanceof Error ? error.message : String(error)}`;

async function fix(
  options: { dir: string; base?: string; write: boolean; ai?: string },
  write: (text: string) => void,
  fail: (text: string) => void,
): Promise<number> {
  try {
    // Loaded here so that `check` does not need the Claude SDK.
    const { runFix, confirmInTerminal } = await import("../agent/command.ts");
    const dir = resolve(options.dir);
    const base = options.base ?? defaultBase(locate(dir).root);
    const confirm = process.stdin.isTTY && process.stdout.isTTY ? confirmInTerminal : undefined;
    return await runFix({ dir, base, write: options.write, ai: options.ai, confirm }, write);
  } catch (error) {
    fail(message(error));
    return 2;
  }
}

/** Runs the command line and returns the exit code. Only `fix` has to wait for it. */
export function run(argv: string[], write: (text: string) => void, fail = write): number | Promise<number> {
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        base: { type: "string" },
        dir: { type: "string", default: "." },
        format: { type: "string", default: "text" },
        strict: { type: "boolean", default: false },
        write: { type: "boolean", default: false },
        ai: { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
    if (values.help) {
      write(help);
      return 0;
    }
    if (positionals.join(" ") === "fix") return fix(values, write, fail);
    if (positionals.join(" ") !== "check") throw new Error("Unknown command. Run `asyncguard --help`.");
    const format = { text: asText, markdown: asMarkdown, json: (r: ScanReport) => JSON.stringify(r, null, 2) }[
      values.format
    ];
    if (!format) throw new Error(`Unknown format "${values.format}". Use text, markdown or json.`);

    const dir = resolve(values.dir);
    const base = values.base ?? defaultBase(locate(dir).root);
    const report = scan({ dir, base });
    write(format(report));

    return report.verdict === "unsafe" || (values.strict && report.verdict === "review") ? 1 : 0;
  } catch (error) {
    fail(message(error));
    return 2;
  }
}
