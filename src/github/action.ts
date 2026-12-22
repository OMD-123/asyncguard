import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Finding } from "../core/types.ts";
import { asMarkdown, title } from "../scan/command.ts";
import { scan } from "../scan/scan.ts";
import { availableCommit, locate } from "../scan/snapshot.ts";
import { upsertComment } from "./comment.ts";

interface Event {
  /** The previous head, on a push. */
  before?: string;
  pull_request?: { number: number; base: { sha: string } };
}

/** Workflow commands end at a newline, so text from the code must not contain one. */
const data = (text: string) => text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
const property = (text: string) => data(text).replaceAll(":", "%3A").replaceAll(",", "%2C");

/** Puts a finding on its line in the pull request's diff. */
function annotation(finding: Finding): string {
  const [, file, line] = /^(.*):(\d+)$/.exec(finding.location ?? "") ?? [];
  const where = file ? `file=${property(file)},line=${line},` : "";
  const kind = finding.level === "breaking" ? "error" : "warning";
  const message = `${finding.title}. ${finding.detail}`.replaceAll("`", "");
  return `::${kind} ${where}title=${property(`AsyncGuard: ${finding.job}`)}::${data(message)}`;
}

/** Checks the checked-out code against the deployed commit and reports on GitHub. */
export async function runAction(env: NodeJS.ProcessEnv, log: (line: string) => void): Promise<number> {
  try {
    const event: Event = env.GITHUB_EVENT_PATH ? JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")) : {};
    const wanted = env.INPUT_BASE || event.pull_request?.base.sha || event.before;
    if (!wanted || /^0+$/.test(wanted)) throw new Error("There is nothing to compare with. Set the `base` input.");

    const folder = env.INPUT_DIR || ".";
    const dir = resolve(env.GITHUB_WORKSPACE ?? ".", folder);
    const report = scan({ dir, base: availableCommit(locate(dir).root, wanted) });

    for (const finding of report.findings) {
      if (finding.level !== "safe") log(annotation(finding));
    }
    const count = (level: Finding["level"]) => report.findings.filter((f) => f.level === level).length;
    log(`AsyncGuard: ${title(report)}. ${count("breaking")} breaking, ${count("review")} to review.`);

    const markdown = asMarkdown(report);
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, markdown);
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `verdict=${report.verdict}\n`);

    if (env.INPUT_COMMENT !== "false" && event.pull_request && env.GITHUB_TOKEN) {
      // One comment per checked folder, so a monorepo can run the action more than once.
      const marker = `<!-- asyncguard ${folder.replace(/[^\w./-]/g, "_")} -->`;
      try {
        await upsertComment({
          api: env.GITHUB_API_URL ?? "https://api.github.com",
          repository: env.GITHUB_REPOSITORY ?? "",
          pull: event.pull_request.number,
          token: env.GITHUB_TOKEN,
          marker,
          body: `${marker}\n${markdown}`.slice(0, 65_000),
          onlyUpdate: report.findings.length === 0 && (report.verdict === "safe" || report.verdict === "empty"),
        });
      } catch (error) {
        // Pull requests from forks get a read-only token. The check result still counts.
        log(`::warning::${data(`AsyncGuard could not comment: ${error instanceof Error ? error.message : error}`)}`);
      }
    }

    const strict = env.INPUT_STRICT === "true";
    return report.verdict === "unsafe" || (strict && report.verdict === "review") ? 1 : 0;
  } catch (error) {
    log(`::error::${data(`AsyncGuard: ${error instanceof Error ? error.message : error}`)}`);
    return 2;
  }
}
