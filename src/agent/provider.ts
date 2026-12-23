import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { CLAUDE, MODEL, type Ask, type Who } from "./agent.ts";
import { claude } from "./claude.ts";
import { nemotron, NEMOTRON, NEMOTRON_MODEL } from "./nemotron.ts";

export type Provider = "claude" | "nemotron";

const keyNames = { claude: "ANTHROPIC_API_KEY", nemotron: "NVIDIA_API_KEY" } as const;

/** Takes only API keys from a .env file, so the file cannot send a key somewhere else. */
export function loadKey(folder: string, env: NodeJS.ProcessEnv = process.env): void {
  const path = join(folder, ".env");
  if (!existsSync(path)) return;
  const file = parseEnv(readFileSync(path, "utf8"));
  for (const name of Object.values(keyNames)) {
    if (!env[name] && file[name]) env[name] = file[name];
  }
}

/** The one asked for, or else the one whose key is set. Claude when neither or both are. */
export function chooseProvider(env: NodeJS.ProcessEnv, asked?: string): Provider {
  if (asked) {
    if (asked !== "claude" && asked !== "nemotron") throw new Error("The AI must be claude or nemotron.");
    return asked;
  }
  return !env.ANTHROPIC_API_KEY && env.NVIDIA_API_KEY ? "nemotron" : "claude";
}

export const hasKey = (env: NodeJS.ProcessEnv, provider: Provider) => !!env[keyNames[provider]];

export const describe = (provider: Provider): Who & { model: string } =>
  provider === "nemotron" ? { ...NEMOTRON, model: NEMOTRON_MODEL } : { ...CLAUDE, model: MODEL };

export function connect(provider: Provider, env: NodeJS.ProcessEnv): Ask {
  if (provider === "claude") return claude();
  if (!env.NVIDIA_API_KEY) {
    throw new Error("No NVIDIA key was found. Put NVIDIA_API_KEY=your-key in a .env file in this folder.");
  }
  return nemotron(env.NVIDIA_API_KEY);
}
