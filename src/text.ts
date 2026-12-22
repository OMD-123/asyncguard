import type { Direction, Level, Report, Verdict } from "./core/types.ts";

export const levelLabel: Record<Level, string> = {
  breaking: "Breaking",
  review: "Review",
  safe: "Safe",
};

export const directionLabel: Record<Direction, string> = {
  "waiting-jobs": "Waiting jobs, new worker",
  "new-jobs": "New jobs, old worker",
  "same-release": "New jobs, new worker",
  both: "Both directions",
};

export const verdictText: Record<Verdict, { title: string; note: string }> = {
  unsafe: {
    title: "Unsafe to deploy",
    note: "Some jobs would fail or be read wrongly. Follow the release plan.",
  },
  review: {
    title: "Needs review",
    note: "Some things could not be confirmed. Check them before you deploy.",
  },
  safe: {
    title: "No breaking change found",
    note: "This compares types only. A change in meaning, such as rupees to paise, would not show.",
  },
  empty: {
    title: "Nothing to check yet",
    note: "Put the job type that is deployed now on the left and your changed type on the right.",
  },
};

/** Keeps text taken from code on one line, and stops it from notifying people on GitHub. */
export const inline = (text: string) =>
  text.replace(/[\r\n]+/g, " ").replaceAll("@", "@\u200b").replaceAll("<!--", "<! --");

export function toMarkdown(report: Report): string {
  const findings = report.findings.map(
    (f) =>
      `- **${levelLabel[f.level]}** ` +
      inline(`(${f.job}${f.location ? `, ${f.location}` : ""}): ${f.title}. ${f.detail}${f.fix ? ` Fix: ${f.fix}` : ""}`),
  );
  return [
    `## AsyncGuard: ${verdictText[report.verdict].title}`,
    "",
    ...(findings.length ? findings : ["No changes to the job data."]),
    "",
    "### Release plan",
    ...report.plan.map((step, i) => `${i + 1}. ${inline(step)}`),
    "",
  ].join("\n");
}
