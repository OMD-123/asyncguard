import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** A problem with what was asked for. Its message is safe to show to the person who asked. */
export class Refused extends Error {}

export interface Source {
  owner: string;
  repo: string;
  pull?: number;
}

/** Accepts `owner/repo`, a repository address or a pull request address on github.com, and nothing else. */
export function parseSource(input: string): Source {
  const match =
    /^(?:(?:https:\/\/)?(?:www\.)?github\.com\/)?([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?(?:\/pull\/(\d{1,9})(?:\/[a-z]*)?)?\/?$/.exec(
      input.trim(),
    );
  if (!match || match[2] === "." || match[2] === "..") {
    throw new Refused("Paste a GitHub repository or pull request address, such as github.com/owner/repo/pull/12.");
  }
  return { owner: match[1]!, repo: match[2]!, ...(match[3] ? { pull: Number(match[3]) } : {}) };
}

/** A branch, tag or commit. It can never be mistaken for an option of Git. */
export function checkRef(ref: string | undefined): string | undefined {
  const value = ref?.trim();
  if (!value) return undefined;
  if (!/^[A-Za-z0-9_][A-Za-z0-9._/-]{0,200}$/.test(value) || value.includes("..")) {
    throw new Refused(`"${value.slice(0, 60)}" is not a branch, tag or commit name.`);
  }
  return value;
}

export function checkFolder(folder: string | undefined): string | undefined {
  const value = folder?.trim().replace(/^\/+|\/+$/g, "");
  if (!value) return undefined;
  if (!/^[A-Za-z0-9_@][A-Za-z0-9._@/-]{0,200}$/.test(value) || value.includes("..")) {
    throw new Refused("The folder must be a path inside the repository, such as services/api.");
  }
  return value;
}

export interface Fetch {
  /** The address Git downloads from. */
  remote: string;
  /** An empty folder that becomes a bare repository. */
  dir: string;
  base?: string;
  head?: string;
  pull?: number;
  /** The only protocol Git may use. Tests use "file". */
  protocol?: "https" | "file";
}

export interface Commits {
  base: string;
  head: string;
  label: string;
}

const API = "https://api.github.com";

/** The base and head commits of a pull request, for when GitHub no longer keeps a merge of them. */
async function pullCommits(remote: string, pull: number) {
  const path = new URL(remote).pathname.replace(/\.git$/, "");
  const response = await fetch(`${API}/repos${path}/pulls/${pull}`, {
    headers: { "User-Agent": "asyncguard", Accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Refused(`GitHub could not show pull request ${pull} (HTTP ${response.status}).`);
  const body = (await response.json()) as { base: { sha: string }; head: { sha: string } };
  return { base: checkRef(body.base.sha)!, head: checkRef(body.head.sha)! };
}

/**
 * Downloads just the two commits to compare, into a bare repository. Nothing is checked out, no
 * stored password is used and no hook can run.
 */
export async function fetchCommits({ remote, dir, base, head, pull, protocol = "https" }: Fetch): Promise<Commits> {
  mkdirSync(dir, { recursive: true });
  const config = join(dirname(dir), "gitconfig");
  writeFileSync(config, "");

  const git = (...args: string[]) =>
    new Promise<string>((resolve, reject) => {
      const safe = ["-c", "credential.helper=", "-c", "core.hooksPath=/dev/null", "-c", "protocol.allow=never"];
      execFile(
        "git",
        [...safe, "-c", `protocol.${protocol}.allow=always`, ...args],
        {
          cwd: dir,
          timeout: 90_000,
          maxBuffer: 1024 * 1024,
          env: { ...process.env, GIT_CONFIG_GLOBAL: config, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
        },
        (error, stdout) => (error ? reject(error) : resolve(stdout.trim())),
      );
    });

  await git("init", "--bare", "--quiet");

  /** Downloads one ref and returns its commit, with `depth` commits of history. */
  async function get(ref: string, depth: number): Promise<string> {
    try {
      await git("fetch", "--quiet", "--no-tags", `--depth=${depth}`, "--end-of-options", remote, ref);
    } catch {
      throw new Refused(`Could not download "${ref}". Check that the repository is public and the name is right.`);
    }
    return git("rev-parse", "FETCH_HEAD");
  }

  async function parent(commit: string): Promise<string> {
    try {
      return await git("rev-parse", "--verify", "--quiet", `${commit}^1`);
    } catch {
      throw new Refused("This commit has nothing before it to compare with. Name the deployed branch or commit.");
    }
  }

  if (pull) {
    const label = `pull request ${pull}`;
    try {
      const merged = await get(`refs/pull/${pull}/merge`, 2);
      return { base: await parent(merged), head: merged, label };
    } catch (error) {
      if (!(error instanceof Refused) || protocol !== "https") throw error;
      const commits = await pullCommits(remote, pull);
      return { base: await get(commits.base, 1), head: await get(commits.head, 1), label };
    }
  }

  if (base) {
    const label = `${base} → ${head ?? "default branch"}`;
    return { base: await get(base, 1), head: await get(head ?? "HEAD", 1), label };
  }
  const newest = await get(head ?? "HEAD", 2);
  return { base: await parent(newest), head: newest, label: `last commit of ${head ?? "the default branch"}` };
}
