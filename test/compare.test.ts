import { describe, expect, it } from "vitest";
import { compare } from "../src/core/compare.ts";

const run = (before: string, after: string) => compare(before, after);
const levels = (before: string, after: string) =>
  run(before, after).findings.map((f) => `${f.level} ${f.direction} ${f.path}`);
const job = (body: string) => `interface OrderJob { ${body} }`;

describe("safe changes", () => {
  it("finds nothing when the types are the same", () => {
    const report = run(job("id: string"), job("id: string"));
    expect(report.verdict).toBe("safe");
    expect(report.findings).toEqual([]);
  });

  it("accepts a new optional field", () => {
    const report = run(job("id: string"), job("id: string; note?: string"));
    expect(report.verdict).toBe("safe");
    expect(report.findings[0]?.level).toBe("safe");
  });
});

describe("waiting jobs meet new workers", () => {
  it("flags a new required field", () => {
    expect(levels(job("id: string"), job("id: string; total: number"))).toEqual([
      "breaking waiting-jobs total",
    ]);
  });

  it("flags an optional field that became required", () => {
    expect(levels(job("note?: string"), job("note: string"))).toContain("breaking waiting-jobs note");
  });

  it("flags a changed type in both directions", () => {
    expect(levels(job("total: number"), job("total: string"))).toEqual([
      "breaking waiting-jobs total",
      "breaking new-jobs total",
    ]);
  });

  it("points out a likely rename", () => {
    const report = run(job("amount: number"), job("amountInPaise: number"));
    expect(report.verdict).toBe("unsafe");
    // Both directions must name the old and the new field the same way round.
    for (const path of ["amountInPaise", "amount"]) {
      expect(report.findings.find((f) => f.path === path)?.detail).toContain(
        "`amount` was renamed to `amountInPaise`",
      );
    }
  });

  it("checks nested objects and arrays", () => {
    const before = `interface Item { sku: string } interface OrderJob { items: Item[] }`;
    const after = `interface Item { sku: string; qty: number } interface OrderJob { items: Item[] }`;
    const report = run(before, after);
    expect(report.jobs).toEqual(["OrderJob"]);
    expect(report.findings[0]?.path).toBe("items[].qty");
  });

  it("flags a removed job", () => {
    const report = run(`${job("id: string")} interface EmailJob { to: string }`, job("id: string"));
    expect(report.findings[0]?.title).toContain("removed or renamed");
  });
});

describe("new jobs meet old workers", () => {
  it("flags a widened union only for old workers", () => {
    expect(levels(job(`status: "new" | "paid"`), job(`status: "new" | "paid" | "held"`))).toEqual([
      "breaking new-jobs status",
    ]);
  });

  it("flags a narrowed union only for waiting jobs", () => {
    expect(levels(job(`status: "new" | "paid"`), job(`status: "new"`))).toEqual([
      "breaking waiting-jobs status",
    ]);
  });

  it("plans a workers-first rollout when only old workers are affected", () => {
    const report = run(job("total: number"), job("total: number | string"));
    expect(report.plan[0]).toContain("Deploy every worker first");
  });
});

describe("things that must not be called safe", () => {
  it("asks for review on any", () => {
    expect(run(job("meta: any"), job("meta: any")).verdict).toBe("review");
  });

  it("asks for review on a type from another file", () => {
    expect(run(job("user: User"), job("user: User")).verdict).toBe("review");
  });

  it("prefers an exact union member over one it cannot read", () => {
    expect(run(job("v: string"), job("v: User | string")).findings.map((f) => f.direction)).not.toContain(
      "waiting-jobs",
    );
  });

  it("asks for review on a type that refers to itself", () => {
    const tree = "interface TreeJob { child?: TreeJob }";
    expect(run(tree, tree).verdict).toBe("review");
  });

  it("warns that a Date arrives as a string", () => {
    const report = run(job("id: string"), job("id: string; at?: Date"));
    expect(report.verdict).toBe("review");
  });

  it("reports syntax errors instead of a verdict", () => {
    const report = run(job("id: string"), "interface OrderJob { id: ");
    expect(report.verdict).toBe("empty");
    expect(report.errors[0]?.side).toBe("after");
  });

  it("does not call empty input safe", () => {
    expect(run("", "").verdict).toBe("empty");
  });
});
