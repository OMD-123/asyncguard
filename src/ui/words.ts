import type { Verdict } from "../core/types.ts";
import type { Tone } from "./icons.tsx";
import type { Result } from "./project/check.ts";

/** The verdict in plain words. */
export const answers: Record<Verdict, { title: string; state: Tone }> = {
  unsafe: { title: "Not safe to release yet", state: "breaking" },
  review: { title: "Check this before you release", state: "review" },
  safe: { title: "Safe to release", state: "ok" },
  empty: { title: "Nothing to check", state: "pending" },
};

export function explain({ verdict, findings }: Pick<Result, "verdict" | "findings">) {
  const count = (level: string) => findings.filter((f) => f.level === level).length;
  if (verdict === "unsafe") {
    const n = count("breaking");
    return `If you release this now, jobs will fail. There ${n === 1 ? "is 1 problem" : `are ${n} problems`} to fix.`;
  }
  if (verdict === "review") {
    const n = count("review");
    if (n === 0) return "Some code could not be read, so it cannot be called safe.";
    return `Nothing is sure to break, but ${n === 1 ? "1 thing needs" : `${n} things need`} your eyes first.`;
  }
  if (verdict === "safe") return "Jobs that are already waiting will still work.";
  return "No BullMQ queues were found in these files.";
}
