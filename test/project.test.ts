import { describe, expect, it } from "vitest";
import { check, queueOf, sampleRuns, worst } from "../src/ui/project/check.ts";
import { deployed, scenarios } from "../src/ui/project/sample.ts";

/** The worst level of each queue for one scenario of the sample project. */
function run(id: string) {
  const result = check(deployed, scenarios.find((s) => s.id === id)!.files);
  const levels = Object.fromEntries(
    ["orders", "receipts", "reports", "emails"].map((queue) => [
      queue,
      worst(result.findings.filter((f) => queueOf(f) === queue)),
    ]),
  );
  return { result, levels };
}

describe("sample project in the browser", () => {
  it("finds the queues, producers and workers", () => {
    const { next } = check(deployed, deployed);

    expect(next.gaps).toEqual([]);
    expect(next.producers.map((p) => `${p.queue}:${p.location}`)).toEqual([
      "orders:orders-api.ts:7",
      "receipts:payment-worker.ts:8",
      "reports:report-scheduler.ts:7",
    ]);
    expect(next.workers.map((w) => w.queue)).toEqual(["orders", "receipts", "reports"]);
  });

  it("calls the unchanged project safe", () => {
    expect(check(deployed, deployed).verdict).toBe("safe");
  });

  it("separates a broken, a doubtful and a safe queue for a field rename", () => {
    const { result, levels } = run("rename");

    expect(result.verdict).toBe("unsafe");
    expect(levels).toMatchObject({ orders: "breaking", reports: "review", receipts: "safe" });
    const orders = result.contracts.find((c) => c.queue === "orders");
    expect(sampleRuns(orders).waiting.every((job) => job.outcome === "broken")).toBe(true);
  });

  it("reports a new value that old workers cannot read", () => {
    const { result, levels } = run("value");

    expect(levels.reports).toBe("breaking");
    expect(result.findings.some((f) => f.direction === "new-jobs")).toBe(true);
  });

  it("reports waiting jobs of a renamed queue", () => {
    const { result, levels } = run("queue");

    expect(levels.receipts).toBe("breaking");
    const receipts = result.contracts.find((c) => c.queue === "receipts");
    expect(sampleRuns(receipts).waiting[0]!.problems[0]!.actual).toBe("no handler for this job");
  });

  it("passes a safe change", () => {
    expect(run("safe").result.verdict).toBe("safe");
  });
});
