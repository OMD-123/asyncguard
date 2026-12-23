import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { CheckRecord, CheckResult, CheckStatus, CheckSummary } from "../check-result.ts";

const columns = "id, repo, label, status, stage, verdict, error, created_at AS createdAt";

interface Patch {
  status?: CheckStatus;
  stage?: string | null;
  label?: string;
  verdict?: string;
  error?: string;
  result?: CheckResult;
}

const summary = (row: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)) as unknown as CheckSummary;

/** Checks and their results, in one SQLite file. */
export class Store {
  #db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.#db = new DatabaseSync(path);
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS checks (
        id TEXT PRIMARY KEY,
        owner TEXT NOT NULL,
        repo TEXT NOT NULL,
        label TEXT NOT NULL,
        status TEXT NOT NULL,
        stage TEXT,
        verdict TEXT,
        error TEXT,
        result TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS checks_by_owner ON checks (owner, created_at DESC);
    `);
  }

  create(owner: string, check: Pick<CheckSummary, "id" | "repo" | "label">): CheckSummary {
    const createdAt = new Date().toISOString();
    this.#db
      .prepare("INSERT INTO checks (id, owner, repo, label, status, created_at) VALUES (?, ?, ?, ?, 'queued', ?)")
      .run(check.id, owner, check.repo, check.label, createdAt);
    return { ...check, status: "queued", createdAt };
  }

  update(id: string, { result, ...patch }: Patch) {
    const values = { ...patch, ...(result ? { result: JSON.stringify(result) } : {}) };
    const names = Object.keys(values);
    this.#db
      .prepare(`UPDATE checks SET ${names.map((name) => `${name} = ?`).join(", ")} WHERE id = ?`)
      .run(...names.map((name) => values[name as keyof typeof values] ?? null), id);
  }

  /** One check with its result. Anyone who has the id can read it, so that it can be shared. */
  get(id: string): CheckRecord | undefined {
    const row = this.#db.prepare(`SELECT ${columns}, result FROM checks WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) return undefined;
    const { result, ...rest } = row;
    return { ...summary(rest), ...(typeof result === "string" ? { result: JSON.parse(result) } : {}) };
  }

  list(owner: string, limit = 50): CheckSummary[] {
    return this.#db
      .prepare(`SELECT ${columns} FROM checks WHERE owner = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`)
      .all(owner, limit)
      .map((row) => summary(row as Record<string, unknown>));
  }

  delete(owner: string, id: string): boolean {
    return Number(this.#db.prepare("DELETE FROM checks WHERE id = ? AND owner = ?").run(id, owner).changes) > 0;
  }

  /** Work that was under way when the server stopped will never finish. */
  abandonUnfinished() {
    this.#db.exec(
      "UPDATE checks SET status = 'failed', stage = NULL, error = 'The server restarted. Run the check again.' " +
        "WHERE status IN ('queued', 'running')",
    );
  }

  /** Keeps the database from growing without end. */
  prune(keep = 500) {
    this.#db
      .prepare("DELETE FROM checks WHERE id NOT IN (SELECT id FROM checks ORDER BY created_at DESC LIMIT ?)")
      .run(keep);
  }

  close() {
    this.#db.close();
  }
}
