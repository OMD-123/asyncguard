import { describe, expect, it } from "vitest";
import { extract } from "../src/core/extract.ts";
import { replay } from "../src/core/replay.ts";
import { examples } from "../src/examples.ts";

/** Replays one example in one direction and returns the sample jobs. */
function run(id: string, direction: "waiting" | "new") {
  const example = examples.find((e) => e.id === id)!;
  const [before, after] = [extract(example.before), extract(example.after)];
  const job = [...after.declarations.keys()].at(-1)!;
  const [sender, receiver] = direction === "waiting" ? [before, after] : [after, before];
  return replay(sender.declarations.get(job)!.shape, receiver.declarations.get(job)!.shape);
}

const outcomes = (id: string, direction: "waiting" | "new") => run(id, direction).map((j) => j.outcome);

describe("replay", () => {
  it("breaks every job after a rename, in both directions", () => {
    expect(outcomes("rename", "waiting")).toEqual(["broken", "broken", "broken", "broken"]);
    expect(outcomes("rename", "new")).toEqual(["broken", "broken", "broken", "broken"]);
    expect(run("rename", "waiting")[0]!.problems[0]).toMatchObject({ path: "amountInPaise", actual: "undefined" });
  });

  it("breaks only the jobs that carry a new status value", () => {
    expect(outcomes("status", "waiting")).toEqual(["ok", "ok", "ok", "ok"]);
    expect(outcomes("status", "new")).toEqual(["ok", "broken", "ok", "broken"]);
  });

  it("points into a list", () => {
    const paths = run("nested", "waiting")[0]!.problems.map((p) => p.path);
    expect(paths).toEqual(["items[].price", "items[].quantity"]);
  });

  it("runs cleanly for a new optional field", () => {
    expect(outcomes("optional", "waiting")).toEqual(["ok", "ok", "ok", "ok"]);
    expect(outcomes("optional", "new")).toEqual(["ok", "ok", "ok", "ok"]);
  });

  it("asks for a check when a type cannot be read", () => {
    expect(new Set(outcomes("review", "waiting"))).toEqual(new Set(["check"]));
  });

  it("breaks everything when there is no handler", () => {
    const shape = extract("interface AJob { id: string }").declarations.get("AJob")!.shape;
    expect(replay(shape, undefined).every((j) => j.outcome === "broken")).toBe(true);
  });
});
