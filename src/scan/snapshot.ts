import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";

/** File contents keyed by path relative to the repository root, with forward slashes. */
export type Snapshot = Map<string, string>;

function git(cwd: string, args: string[], input?: string): Buffer {
  return execFileSync("git", args, { cwd, input, maxBuffer: 512 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"] });
}

const wanted = (file: string) =>
  !/(^|\/)(node_modules|dist|build|coverage)\//.test(file) &&
  (/\.[cm]?tsx?$/.test(file) || /(^|\/)(tsconfig[^/]*|package)\.json$/.test(file));

/** Git may check files out with other line endings than it stores. */
const lines = (text: string) => text.replaceAll("\r\n", "\n");

/** The repository root and the path of `dir` below it, such as "services/api/" or "". */
export function locate(dir: string): { root: string; prefix: string } {
  try {
    return {
      root: git(dir, ["rev-parse", "--show-toplevel"]).toString().trim(),
      prefix: git(dir, ["rev-parse", "--show-prefix"]).toString().trim(),
    };
  } catch {
    throw new Error(`${dir} is not inside a Git repository.`);
  }
}

export function refExists(root: string, ref: string): boolean {
  try {
    git(root, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

/** A ref that exists locally, fetched from origin when a shallow checkout does not have it. */
export function availableCommit(root: string, ref: string): string {
  const local = [ref, `origin/${ref}`].find((candidate) => refExists(root, candidate));
  if (local) return local;
  try {
    git(root, ["fetch", "--no-tags", "--depth=1", "--end-of-options", "origin", ref]);
    return git(root, ["rev-parse", "FETCH_HEAD"]).toString().trim();
  } catch {
    throw new Error(`Git does not have "${ref}" and could not fetch it. Check out with \`fetch-depth: 0\`.`);
  }
}

/** Reads the files of a commit straight from Git, without checking anything out. */
export function readCommit(root: string, ref: string): Snapshot {
  if (!refExists(root, ref)) throw new Error(`Git does not know the ref "${ref}".`);

  const blobs = git(root, ["ls-tree", "-r", "-z", "--full-tree", "--end-of-options", ref])
    .toString()
    .split("\0")
    .flatMap((entry) => {
      const [meta = "", file = ""] = entry.split("\t");
      const [mode, type, sha] = meta.split(" ");
      // Mode 120000 is a symbolic link.
      return type === "blob" && mode !== "120000" && sha && wanted(file) ? [{ sha, file }] : [];
    });

  const snapshot: Snapshot = new Map();
  if (blobs.length === 0) return snapshot;

  const output = git(root, ["cat-file", "--batch"], blobs.map((b) => b.sha).join("\n") + "\n");
  let offset = 0;
  for (const { file } of blobs) {
    // Each entry is "<sha> blob <size>\n<content>\n".
    const newline = output.indexOf("\n", offset);
    const size = Number(output.subarray(offset, newline).toString().split(" ")[2]);
    snapshot.set(file, lines(output.subarray(newline + 1, newline + 1 + size).toString("utf8")));
    offset = newline + 1 + size + 1;
  }
  return snapshot;
}

/** Reads the files as they are on disk, including uncommitted and new files that Git does not ignore. */
export function readWorkingTree(root: string): Snapshot {
  const files = git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"])
    .toString()
    .split("\0")
    .filter(wanted);

  const snapshot: Snapshot = new Map();
  for (const file of files) {
    const full = `${root}/${file}`;
    if (existsSync(full) && statSync(full).isFile()) snapshot.set(file, lines(readFileSync(full, "utf8")));
  }
  return snapshot;
}
