// Creates a small throwaway repository with a risky change, then checks it.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = mkdtempSync(join(tmpdir(), "asyncguard-demo-"));
const identity = { GIT_AUTHOR_NAME: "demo", GIT_AUTHOR_EMAIL: "demo@example.com" };
const env = { ...process.env, ...identity, GIT_COMMITTER_NAME: "demo", GIT_COMMITTER_EMAIL: "demo@example.com" };
const git = (...args) => execFileSync("git", args, { cwd: dir, env, stdio: "pipe" }).toString().trim();
const write = (file, text) => writeFileSync(join(dir, file), text);

const types = (field) => `export interface OrderJob {
  orderId: string;
  ${field}: number;
}
`;

// The demo repository borrows this project's BullMQ instead of installing its own.
const modules = join(dir, "node_modules");
symlinkSync(fileURLToPath(new URL("../node_modules", import.meta.url)), modules, "junction");

try {
  git("init", "--quiet");
  write(".gitignore", "node_modules\n");
  write("types.ts", types("amount"));
  write(
    "api.ts",
    `import { Queue } from "bullmq";
import type { OrderJob } from "./types";

const orders = new Queue<OrderJob>("orders");

export const createOrder = (data: OrderJob) => orders.add("process", data);
`,
  );
  write(
    "worker.ts",
    `import { Worker, type Job } from "bullmq";
import type { OrderJob } from "./types";

new Worker("orders", async (job: Job<OrderJob>) => {
  console.log(job.data.orderId);
});
`,
  );
  git("add", "-A");
  git("update-ref", "refs/heads/main", git("commit-tree", git("write-tree"), "-m", "deployed"));

  write("types.ts", types("amountInPaise"));
  console.log("Change in this demo: `amount` was renamed to `amountInPaise`.\n");

  const cli = fileURLToPath(new URL("../dist-cli/cli.js", import.meta.url));
  spawnSync(process.execPath, [cli, "check", "--dir", dir, "--base", "main"], { stdio: "inherit" });
} finally {
  // Remove the link first, so the real node_modules is never touched.
  unlinkSync(modules);
  rmSync(dir, { recursive: true, force: true });
}
