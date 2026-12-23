import { describe, expect, it } from "vitest";
import { diffLines } from "../src/ui/lines.ts";
import { build, neighbours } from "../src/ui/model.ts";
import { check } from "../src/ui/project/check.ts";
import { deployed, scenarios } from "../src/ui/project/sample.ts";

const desk = (id: string) => {
  const after = scenarios.find((s) => s.id === id)!.files;
  return build(check(deployed, after), deployed, after);
};
const sheet = (id: string, file: string) => desk(id).sheets.find((s) => s.file === file)!;

describe("the desk", () => {
  it("puts a sheet for every file and marks the ones the change breaks", () => {
    const { sheets, threads } = desk("rename");

    expect(sheets.map((s) => s.file).sort()).toEqual(Object.keys(deployed).sort());
    expect(sheet("rename", "payment-worker.ts")).toMatchObject({ state: "breaking", changed: true });
    expect(sheet("rename", "receipt-worker.ts")).toMatchObject({ state: "ok", changed: false });
    expect(threads).toContainEqual({ from: "orders-api.ts", to: "payment-worker.ts", queue: "orders", state: "breaking" });
  });

  it("puts a worker to the right of the file that sends it jobs, without two sheets on one spot", () => {
    const { sheets } = desk("rename");
    const at = (file: string) => sheets.find((s) => s.file === file)!;

    expect(at("payment-worker.ts").column).toBeGreaterThan(at("orders-api.ts").column);
    expect(at("receipt-worker.ts").column).toBeGreaterThan(at("payment-worker.ts").column);
    expect(new Set(sheets.map((s) => `${s.column},${s.row}`)).size).toBe(sheets.length);
  });

  it("describes a file by what it does after the change", () => {
    const about = sheet("queue", "receipt-worker.ts").about;

    expect(about).toBe("Processes emails jobs");
  });

  it("names each neighbouring file once", () => {
    const { threads } = desk("queue");
    const names = neighbours(threads, "payment-worker.ts").map((n) => `${n.out}|${n.file}`);

    expect(names).toEqual([...new Set(names)]);
  });
});

describe("the line by line comparison", () => {
  it("shows the removed line before the added one, numbered in its own file", () => {
    expect(diffLines("a\nb\nc\n", "a\nB\nc\n")).toEqual([
      { type: "same", text: "a", number: 1 },
      { type: "del", text: "b", number: 2 },
      { type: "add", text: "B", number: 2 },
      { type: "same", text: "c", number: 3 },
    ]);
  });

  it("handles a file that is new or was removed", () => {
    expect(diffLines("", "x").map((l) => l.type)).toEqual(["add"]);
    expect(diffLines("x", "").map((l) => l.type)).toEqual(["del"]);
  });
});
