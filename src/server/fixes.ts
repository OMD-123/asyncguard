import { randomUUID } from "node:crypto";
import type { FixResult, FixState } from "../check-result.ts";
import type { FixInput } from "./fix.ts";
import { Refused } from "./github.ts";

export type RunFix = (input: FixInput, log: (line: string) => void) => Promise<FixResult>;

const KEPT = 20;

/**
 * Fix runs, one at a time, held in memory. Each one spends the owner's model credits, so few may
 * wait. A restart forgets them.
 */
export function createFixes(run: RunFix, capacity = 3) {
  const runs = new Map<string, { owner: string; state: FixState }>();
  let waiting = 0;
  let last: Promise<void> = Promise.resolve();

  return {
    get full() {
      return waiting >= capacity;
    },
    add(owner: string, input: FixInput): FixState {
      const state: FixState = { id: randomUUID(), status: "queued", log: [] };
      runs.set(state.id, { owner, state });
      for (const [id, { state: old }] of runs) {
        if (runs.size <= KEPT) break;
        if (old.status === "done" || old.status === "failed") runs.delete(id);
      }
      waiting++;
      last = last.then(async () => {
        waiting--;
        state.status = "running";
        try {
          state.result = await run(input, (line) => state.log.push(line));
          state.status = "done";
        } catch (error) {
          if (!(error instanceof Refused)) console.error("The AI fix failed:", error);
          state.error = error instanceof Refused ? error.message : "The fix could not be completed.";
          state.status = "failed";
        }
      });
      return state;
    },
    get(owner: string, id: string): FixState | undefined {
      const found = runs.get(id);
      return found?.owner === owner ? found.state : undefined;
    },
    idle: () => last,
  };
}
