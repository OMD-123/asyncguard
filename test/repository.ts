import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll } from "vitest";

export type Files = Record<string, string | null>;

const created: string[] = [];
afterAll(() => {
  for (const dir of created) {
    // Remove the link first, so the real node_modules is never touched.
    try {
      unlinkSync(join(dir, "node_modules"));
    } catch {
      // This folder had no link.
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A folder that is removed after the tests. */
export function temporary(): string {
  const dir = mkdtempSync(join(tmpdir(), "asyncguard-"));
  created.push(dir);
  return dir;
}

export function git(dir: string, ...args: string[]): string {
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  };
  return execFileSync("git", args, { cwd: dir, env, stdio: "pipe" }).toString().trim();
}

/** A repository with `before` committed on main and `after` left uncommitted on top. */
export function repository(before: Files, after: Files = {}, install = true): string {
  const dir = temporary();
  const write = (files: Files) => {
    for (const [file, text] of Object.entries(files)) {
      const full = join(dir, file);
      if (text === null) rmSync(full);
      else {
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, text);
      }
    }
  };
  // The real BullMQ types, as in a project after `npm install`.
  if (install) symlinkSync(resolve("node_modules"), join(dir, "node_modules"), "junction");
  git(dir, "init", "--quiet");
  write({ ".gitignore": "node_modules\n", ...before });
  git(dir, "add", "-A");
  git(dir, "update-ref", "refs/heads/main", git(dir, "commit-tree", git(dir, "write-tree"), "-m", "base"));
  write(after);
  return dir;
}

export const types = (fields: string) => `export interface OrderJob {\n  orderId: string;\n  ${fields}\n}\n`;

const api = `import { Queue } from "bullmq";
import type { OrderJob } from "./types";

export const orders = new Queue<OrderJob>("orders");

export async function create(data: OrderJob) {
  await orders.add("process", data);
}
`;

const worker = `import { Worker, type Job } from "bullmq";
import type { OrderJob } from "./types";

new Worker("orders", async (job: Job<OrderJob>) => {
  console.log(job.data.orderId);
});
`;

export const app = { "src/types.ts": types("amount: number;"), "src/api.ts": api, "src/worker.ts": worker };

export const sender = (payload: string, job = "welcome") => `import { Queue } from "bullmq";

const emails = new Queue("emails");

export const send = () => emails.add("${job}", ${payload});
`;

export const receiver = (type: string) => `import { Worker, type Job } from "bullmq";

new Worker("emails", async (job: Job<${type}>) => {
  console.log(job.data);
});
`;
