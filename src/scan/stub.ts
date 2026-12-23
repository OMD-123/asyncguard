/** Just enough of BullMQ for the type checker, for code whose packages are not installed. */
export const BULLMQ_TYPES = `export interface Job<T = any> { data: T; name: string; id?: string }
export class Queue<T = any> {
  constructor(name: string, options?: unknown);
  add(name: string, data: T, options?: unknown): Promise<Job<T>>;
  addBulk(jobs: { name: string; data: T }[]): Promise<Job<T>[]>;
}
export class Worker<T = any> {
  constructor(name: string, processor: (job: Job<T>) => unknown, options?: unknown);
  on(event: string, listener: (...args: any[]) => void): this;
}`;
