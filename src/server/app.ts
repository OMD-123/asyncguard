import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import type { AiInfo, CheckRecord, CheckRequest } from "../check-result.ts";
import { checkFixInput, MAX_FIX_LENGTH } from "./fix.ts";
import type { createFixes } from "./fixes.ts";
import { checkFolder, checkRef, parseSource, Refused } from "./github.ts";
import type { createQueue } from "./queue.ts";
import type { Store } from "./store.ts";

export interface App {
  store: Store;
  queue: ReturnType<typeof createQueue>;
  /** The built web page. Left out, only the API is served. */
  staticDir?: string;
  /** Host names this server answers to. Undefined accepts any name. */
  hosts?: Set<string>;
  /** How many checks one address may start in a minute. */
  perMinute?: number;
  /** Fixes by a model. `info` is asked each time, so a key added later is found. */
  ai?: { info: () => AiInfo | null; fixes: ReturnType<typeof createFixes> };
}

const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
};

const security = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy":
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; " +
    "frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

function send(res: ServerResponse, status: number, body?: unknown) {
  res.writeHead(status, { ...security, "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(body === undefined ? "" : JSON.stringify(body));
}

async function readJson(req: IncomingMessage, limit = 4_000): Promise<Record<string, unknown>> {
  // A page of another site cannot send this type without asking first, and the server never agrees.
  if (!req.headers["content-type"]?.startsWith("application/json")) throw new Refused("Send the request as JSON.");
  let text = "";
  let long = false;
  // Decoded as one stream, so a character split between two chunks stays whole.
  req.setEncoding("utf8");
  for await (const chunk of req) {
    // The rest is still read: an answer sent in the middle of an upload can get lost on the way.
    long ||= text.length + chunk.length > limit;
    if (!long) text += chunk;
  }
  if (long) throw new Refused("The request is too long.");
  try {
    const value = JSON.parse(text);
    if (value && typeof value === "object") return value;
  } catch {
    // Reported below.
  }
  throw new Refused("The request is not valid JSON.");
}

/** A random id the page keeps, so that each browser sees its own history. It is not a sign-in. */
const ownerOf = (req: IncomingMessage) => {
  const value = req.headers["x-client"];
  return typeof value === "string" && /^[A-Za-z0-9-]{16,64}$/.test(value) ? value : undefined;
};

const text = (value: unknown) => (typeof value === "string" ? value : undefined);

/** The files a repository check kept for a fix. */
function keptFor(check: CheckRecord | undefined) {
  const files = check?.result?.forFix;
  if (!files) throw new Refused("Run this check again, then ask for the fix.");
  return files;
}

/** Allows each address so many requests a minute. */
function limiter(perMinute: number) {
  const recent = new Map<string, number[]>();
  return (address = "") => {
    const now = Date.now();
    const times = (recent.get(address) ?? []).filter((time) => now - time < 60_000);
    if (times.length >= perMinute) return true;
    recent.set(address, [...times, now]);
    if (recent.size > 1000) recent.clear();
    return false;
  };
}

export function createHandler({ store, queue, staticDir, hosts, perMinute = 10, ai }: App) {
  const tooMany = limiter(perMinute);
  const tooManyFixes = limiter(3);

  async function api(req: IncomingMessage, res: ServerResponse, path: string) {
    if (path === "/api/health" && req.method === "GET") return send(res, 200, { ok: true, ai: ai?.info() ?? null });

    const [, id] = /^\/api\/checks\/([0-9a-f-]{36})$/.exec(path) ?? [];
    if (id && req.method === "GET") {
      const check = store.get(id);
      return check ? send(res, 200, check) : send(res, 404, { error: "There is no such check." });
    }

    const owner = ownerOf(req);
    if (!owner) return send(res, 400, { error: "The request has no client id." });

    if (id && req.method === "DELETE") {
      return store.delete(owner, id) ? send(res, 204) : send(res, 404, { error: "There is no such check." });
    }
    if (path === "/api/checks" && req.method === "GET") return send(res, 200, store.list(owner));

    const [, fix] = /^\/api\/fixes\/([0-9a-f-]{36})$/.exec(path) ?? [];
    if (fix && req.method === "GET") {
      const state = ai?.fixes.get(owner, fix);
      return state ? send(res, 200, state) : send(res, 404, { error: "There is no such fix." });
    }
    if (path === "/api/fixes" && req.method === "POST") {
      if (!ai?.info()) return send(res, 503, { error: "The server has no AI key." });
      // A repository check is named. The files of the sample come with the request.
      const body = await readJson(req, MAX_FIX_LENGTH * 2);
      const input = typeof body.check === "string" ? keptFor(store.get(body.check)) : checkFixInput(body);
      if (ai.fixes.full) return send(res, 503, { error: "The AI is busy. Try again in a few minutes." });
      if (tooManyFixes(req.socket.remoteAddress)) {
        return send(res, 429, { error: "Too many fixes in one minute. Wait a moment." });
      }
      return send(res, 202, ai.fixes.add(owner, input));
    }

    if (path === "/api/checks" && req.method === "POST") {
      const body = (await readJson(req)) as Partial<Record<keyof CheckRequest, unknown>>;
      const source = parseSource(text(body.source) ?? "");
      const base = checkRef(text(body.base));
      const head = checkRef(text(body.head));
      const folder = checkFolder(text(body.folder));
      if (queue.full) return send(res, 503, { error: "The server is busy. Try again in a few minutes." });
      if (tooMany(req.socket.remoteAddress)) {
        return send(res, 429, { error: "Too many checks in one minute. Wait a moment." });
      }

      const check = store.create(owner, {
        id: randomUUID(),
        repo: `${source.owner}/${source.repo}`,
        label: source.pull ? `pull request ${source.pull}` : base ? `${base} → ${head ?? "default"}` : "last commit",
      });
      queue.add({
        id: check.id,
        remote: `https://github.com/${source.owner}/${source.repo}.git`,
        pull: source.pull,
        base,
        head,
        folder,
      });
      store.prune();
      return send(res, 202, check);
    }

    return send(res, 404, { error: "Not found." });
  }

  async function page(res: ServerResponse, path: string) {
    const file = normalize(join(staticDir!, path === "/" ? "index.html" : path));
    if (!file.startsWith(normalize(staticDir! + sep))) return send(res, 404, { error: "Not found." });
    try {
      const body = await readFile(file);
      const cache = path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache";
      res.writeHead(200, {
        ...security,
        "Content-Type": types[extname(file)] ?? "application/octet-stream",
        "Cache-Control": cache,
      });
      res.end(body);
    } catch {
      send(res, 404, { error: "Not found." });
    }
  }

  return (req: IncomingMessage, res: ServerResponse) => {
    const answer = async () => {
      // Stops another site from reaching a server on this computer under a name of its own.
      const host = (req.headers.host ?? "").replace(/:\d+$/, "");
      if (hosts && !hosts.has(host)) return send(res, 403, { error: "Unknown host name." });

      const path = new URL(req.url ?? "/", "http://localhost").pathname;
      if (path.startsWith("/api/")) return api(req, res, path);
      if (staticDir && req.method === "GET") return page(res, path);
      return send(res, 404, { error: "Not found." });
    };
    answer().catch((error) => {
      if (error instanceof Refused) return send(res, 400, { error: error.message });
      console.error(error);
      send(res, 500, { error: "Something went wrong on the server." });
    });
  };
}
