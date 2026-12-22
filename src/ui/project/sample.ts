/** A small made-up shop, used to show the checker. The screen scans these files for real. */
export type Files = Record<string, string>;

export const deployed: Files = {
  "jobs.ts": `export interface OrderJob {
  orderId: string;
  customerId: string;
  amount: number;
}

export interface ReceiptJob {
  orderId: string;
  email: string;
}

export interface ReportJob {
  reportId: string;
  format: "csv" | "pdf";
}
`,
  "orders-api.ts": `import { Queue } from "bullmq";
import type { OrderJob } from "./jobs";

const orders = new Queue<OrderJob>("orders");

export function placeOrder(orderId: string, customerId: string, amount: number) {
  return orders.add("charge", { orderId, customerId, amount });
}
`,
  "payment-worker.ts": `import { Queue, Worker, type Job } from "bullmq";
import type { OrderJob, ReceiptJob } from "./jobs";

const receipts = new Queue<ReceiptJob>("receipts");

new Worker<OrderJob>("orders", async (job: Job<OrderJob>) => {
  await charge(job.data.customerId, job.data.amount);
  await receipts.add("send", { orderId: job.data.orderId, email: "buyer@example.com" });
});
`,
  "receipt-worker.ts": `import { Worker, type Job } from "bullmq";
import type { ReceiptJob } from "./jobs";

new Worker<ReceiptJob>("receipts", async (job: Job<ReceiptJob>) => {
  await mail(job.data.email, job.data.orderId);
});
`,
  "report-scheduler.ts": `import { Queue } from "bullmq";
import type { ReportJob } from "./jobs";

const reports = new Queue<ReportJob>("reports");

export function nightly(reportId: string) {
  return reports.add("build", { reportId, format: "csv" });
}
`,
  "report-worker.ts": `import { Worker, type Job } from "bullmq";
import type { ReportJob } from "./jobs";

new Worker<ReportJob>("reports", async (job: Job<ReportJob>) => {
  await build(job.data.reportId, job.data.format);
});
`,
};

/** Replaces text that must be there, so a scenario cannot silently do nothing. */
function edit(files: Files, file: string, from: string, to: string): Files {
  const text = files[file]!;
  if (!text.includes(from)) throw new Error(`${file} does not contain ${from}`);
  return { ...files, [file]: text.replaceAll(from, to) };
}

const renamed = [
  ["jobs.ts", "  amount: number;", "  amountInPaise: number;"],
  ["jobs.ts", "  email: string;\n}", "  email: string;\n  locale?: string;\n}"],
  ["jobs.ts", '  format: "csv" | "pdf";', '  format: "csv" | "pdf";\n  requestedAt?: Date;'],
  ["orders-api.ts", "amount: number)", "amountInPaise: number)"],
  ["orders-api.ts", "customerId, amount }", "customerId, amountInPaise }"],
  ["payment-worker.ts", "job.data.amount)", "job.data.amountInPaise)"],
] as const;

const apply = (changes: readonly (readonly [string, string, string])[]) =>
  changes.reduce((files, [file, from, to]) => edit(files, file, from, to), deployed);

export const scenarios = [
  { id: "rename", label: "Rename a field", files: apply(renamed) },
  {
    id: "value",
    label: "Add a new value",
    files: apply([["jobs.ts", '"csv" | "pdf"', '"csv" | "pdf" | "xlsx"']]),
  },
  {
    id: "queue",
    label: "Rename a queue",
    files: apply([["receipt-worker.ts", '"receipts"', '"emails"'], ["payment-worker.ts", '"receipts"', '"emails"']]),
  },
  {
    id: "safe",
    label: "Safe change",
    files: apply([["jobs.ts", "  email: string;\n}", "  email: string;\n  locale?: string;\n}"]]),
  },
];
