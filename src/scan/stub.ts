/** Just enough of BullMQ for the type checker, for code whose packages are not installed. */
export const BULLMQ_TYPES = `export interface Job<T = any> {
  data: T;
  name: string;
  id?: string;
  opts: any;
  progress: any;
  attemptsMade: number;
  timestamp: number;
  returnvalue: any;
  failedReason: string;
  updateProgress(progress: number | object): Promise<void>;
  log(row: string): Promise<number>;
  remove(): Promise<void>;
  retry(): Promise<void>;
}
export class Queue<T = any> {
  constructor(name: string, options?: unknown);
  add(name: string, data: T, options?: unknown): Promise<Job<T>>;
  addBulk(jobs: { name: string; data: T }[]): Promise<Job<T>[]>;
  on(event: string, listener: (...args: any[]) => void): this;
  getJob(id: string): Promise<Job<T> | undefined>;
  getJobs(types?: any, start?: number, end?: number, asc?: boolean): Promise<Job<T>[]>;
  getJobCounts(...types: string[]): Promise<{ [type: string]: number }>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  close(): Promise<void>;
}
export class Worker<T = any> {
  constructor(name: string, processor: (job: Job<T>) => unknown, options?: unknown);
  on(event: string, listener: (...args: any[]) => void): this;
  pause(): Promise<void>;
  resume(): void;
  close(): Promise<void>;
}`;
