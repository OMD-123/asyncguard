import { parentPort, workerData } from "node:worker_threads";
import { ModelError } from "../agent/nemotron.ts";
import { connect, describe, type Provider } from "../agent/provider.ts";
import { propose, type FixInput } from "./fix.ts";

export interface FixWork {
  input: FixInput;
  provider: Provider;
  env: NodeJS.ProcessEnv;
}

// The agent type checks between calls to the model, so it runs away from the request loop.
const { input, provider, env } = workerData as FixWork;
try {
  const log = (line: string) => parentPort!.postMessage({ log: line });
  const result = await propose(input, connect(provider, env), describe(provider), log);
  parentPort!.postMessage({ result });
} catch (error) {
  console.error("The AI fix failed:", error instanceof Error ? error.message : error);
  parentPort!.postMessage({
    error: error instanceof ModelError ? error.message : "The fix could not be completed.",
  });
}
