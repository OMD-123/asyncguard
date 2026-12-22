import { describe, expect, it } from "vitest";
import { run } from "../src/scan/command.ts";
import { scan } from "../src/scan/scan.ts";
import { app, receiver, repository, sender, types, type Files } from "./repository.ts";

const check = (before: Files, after: Files = {}) => scan({ dir: repository(before, after), base: "main" });

describe("scan", { timeout: 120_000 }, () => {
  it("finds a renamed field in both directions", () => {
    const report = check(app, { "src/types.ts": types("amountInPaise: number;") });

    expect(report.verdict).toBe("unsafe");
    expect(report.jobs).toEqual(["orders / process"]);
    expect(report.findings.map((f) => [f.direction, f.path])).toEqual(
      expect.arrayContaining([
        ["waiting-jobs", "amountInPaise"],
        ["new-jobs", "amount"],
      ]),
    );
    expect(report.findings[0]?.location).toMatch(/^src\/(api|worker)\.ts:\d+$/);
  });

  it("reports nothing for unchanged files", () => {
    const report = check(app);

    expect(report).toMatchObject({ verdict: "safe", unchanged: true, findings: [], notes: [] });
    expect(report.summary).toMatchObject({ queues: 1, producers: 1, workers: 1 });
  });

  it("accepts a new optional field", () => {
    const report = check(app, { "src/types.ts": types("amount: number;\n  note?: string;") });

    expect(report.verdict).toBe("safe");
    expect(report.findings.map((f) => f.path)).toEqual(["note"]);
  });

  it("asks for review when a Date goes through the queue", () => {
    const report = check(app, { "src/types.ts": types("amount: number;\n  paidAt?: Date;") });

    expect(report.verdict).toBe("review");
    expect(report.findings.some((f) => f.detail.includes("string, not a Date"))).toBe(true);
  });

  it("reads untyped producers and catches a field the worker still needs", () => {
    const before = {
      "api.ts": sender(`{ userId: "1", locale: "en" }`),
      "worker.ts": receiver("{ userId: string; locale: string }"),
    };
    const report = check(before, { "api.ts": sender(`{ userId: "1" }`) });

    expect(report.verdict).toBe("unsafe");
    expect(report.findings.map((f) => [f.direction, f.path])).toEqual([["same-release", "locale"]]);
  });

  it("reports a removed worker", () => {
    const report = check(app, { "src/worker.ts": null });

    expect(report.verdict).toBe("unsafe");
    expect(report.findings[0]?.title).toContain("worker for queue `orders` was removed");
  });

  it("reports a job name the worker has no case for", () => {
    const dispatcher = `import { Worker } from "bullmq";

new Worker("emails", async (job) => {
  switch (job.name) {
    case "welcome":
      return;
    default:
      throw new Error(job.name);
  }
});
`;
    const report = check(
      { "api.ts": sender("{ userId: 1 }"), "worker.ts": dispatcher },
      { "reset.ts": sender("{ userId: 1 }", "reset") },
    );

    expect(report.verdict).toBe("unsafe");
    expect(report.findings.some((f) => f.title.includes("`reset` jobs") && f.direction === "same-release")).toBe(true);
  });

  it("does not call a change safe when a queue name cannot be read", () => {
    const hidden = `import { Queue } from "bullmq";

export const make = (region: string) => new Queue("orders-" + region).add("x", {});
`;
    const report = check(app, { "src/regions.ts": hidden });

    expect(report.verdict).toBe("review");
    expect(report.notes.join(" ")).toContain("queue name is built at run time");
  });

  it("asks for review, not breaking, when the worker lives elsewhere", () => {
    const before = { "api.ts": sender(`{ userId: "1", locale: "en" }`) };
    const report = check(before, { "api.ts": sender(`{ userId: "1" }`) });

    expect(report.verdict).toBe("review");
    expect(report.notes.join(" ")).toContain("has no worker here");
  });

  it("warns when BullMQ is not installed", () => {
    const report = scan({ dir: repository(app, {}, false), base: "main" });

    expect(report.verdict).toBe("review");
    expect(report.notes.join(" ")).toContain("BullMQ is not installed");
  });

  it("asks for review when an injected queue cannot be followed", () => {
    const injected = `import { Queue } from "bullmq";

export class AudioService {
  constructor(private audio: Queue) {}
  start() {
    return this.audio.add("encode", { id: 1 });
  }
}
`;
    const report = check(app, { "src/service.ts": injected });

    expect(report.verdict).toBe("review");
    expect(report.notes.join(" ")).toContain("cannot be read");
  });

  it("does not treat a different text value as a type change", () => {
    const before = { "api.ts": sender(`{ locale: "en", count: 1, urgent: true, tags: ["a"] }`) };
    const report = check(before, { "api.ts": sender(`{ locale: "fr", count: 2, urgent: false, tags: ["b"] }`) });

    expect(report.findings).toEqual([]);
    expect(report.verdict).toBe("safe");
  });
});

describe("command", { timeout: 120_000 }, () => {
  const invoke = (...args: string[]) => {
    const output: string[] = [];
    const code = run(args, (text) => output.push(text));
    return { code, text: output.join("\n") };
  };

  it("exits with 1 and prints a release plan when unsafe", () => {
    const dir = repository(app, { "src/types.ts": types("amountInPaise: number;") });
    const { code, text } = invoke("check", "--dir", dir);

    expect(code).toBe(1);
    expect(text).toContain("Unsafe to deploy");
    expect(text).toContain("Release plan");
  });

  it("exits with 2 for a ref that does not exist", () => {
    const { code, text } = invoke("check", "--dir", repository(app), "--base", "nope");

    expect(code).toBe(2);
    expect(text).toContain('does not know the ref "nope"');
  });
});
