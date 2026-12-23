import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Snapshot } from "../scan/snapshot.ts";

/** A patch from `before` to `after`, made by Git in a temporary folder. */
export function diff(before: Snapshot, after: Snapshot, files: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "asyncguard-diff-"));
  try {
    for (const [side, snapshot] of [["a", before], ["b", after]] as const) {
      mkdirSync(join(dir, side));
      for (const file of files) {
        const text = snapshot.get(file);
        if (text === undefined) continue;
        mkdirSync(dirname(join(dir, side, file)), { recursive: true });
        writeFileSync(join(dir, side, file), text);
      }
    }
    const args = ["-c", "core.autocrlf=false", "diff", "--no-index", "--no-ext-diff", "--no-color", "--no-prefix"];
    try {
      return execFileSync("git", [...args, "a", "b"], { cwd: dir, stdio: "pipe" }).toString();
    } catch (error) {
      // Git exits with 1 when the two sides differ.
      const { status, stdout } = error as { status?: number; stdout?: Buffer };
      if (status === 1 && stdout) return stdout.toString();
      throw error;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
