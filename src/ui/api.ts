import type { AiInfo, CheckRecord, CheckRequest, CheckSummary, FixState } from "../check-result.ts";

const KEY = "asyncguard.client";
let fallback: string | undefined;

/** A random id kept in this browser, so that the history shows its own checks. */
function client(): string {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved) return saved;
    const made = crypto.randomUUID();
    localStorage.setItem(KEY, made);
    return made;
  } catch {
    return (fallback ??= crypto.randomUUID());
  }
}

export const NO_SERVER = ["localhost", "127.0.0.1"].includes(globalThis.location?.hostname)
  ? "The server is not running, so only the sample works. Start it with: npm run server"
  : "The server did not answer. It may be waking up, so try again in a minute.";

async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/${path}`, {
      method,
      headers: { "X-Client": client(), ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error(NO_SERVER);
  }
  if (response.status === 204) return undefined as T;
  // Anything that is not JSON came from something other than the AsyncGuard server.
  const answer = await response.json().catch(() => undefined);
  if (response.ok && answer !== undefined) return answer as T;
  throw new Error((answer as { error?: string } | undefined)?.error ?? NO_SERVER);
}

export const api = {
  create: (request: CheckRequest) => call<CheckSummary>("checks", "POST", request),
  list: () => call<CheckSummary[]>("checks"),
  get: (id: string) => call<CheckRecord>(`checks/${encodeURIComponent(id)}`),
  remove: (id: string) => call<void>(`checks/${encodeURIComponent(id)}`, "DELETE"),
  health: () => call<{ ai: AiInfo | null }>("health"),
  /** A repository check is named. The sample sends its files. */
  fix: (request: { check: string } | { before: Record<string, string>; after: Record<string, string> }) =>
    call<FixState>("fixes", "POST", request),
  fixStatus: (id: string) => call<FixState>(`fixes/${encodeURIComponent(id)}`),
};
