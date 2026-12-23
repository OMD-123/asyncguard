import { parentPort, workerData } from "node:worker_threads";
import { inspect, type Inspection } from "./inspect.ts";

// Type checking a large project blocks for a long time, so it runs away from the request loop.
try {
  parentPort!.postMessage({ result: inspect(workerData as Inspection) });
} catch (error) {
  parentPort!.postMessage({ error: error instanceof Error ? error.message : String(error) });
}
