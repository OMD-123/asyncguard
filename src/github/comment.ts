interface Comment {
  id: number;
  body?: string;
  user?: { type?: string };
}

export interface CommentRequest {
  api: string;
  repository: string;
  pull: number;
  token: string;
  /** A hidden first line that identifies our own comment. */
  marker: string;
  body: string;
  /** Update an earlier comment, but do not start one. */
  onlyUpdate: boolean;
}

/** Keeps one comment on the pull request and rewrites it on every run. */
export async function upsertComment(request: CommentRequest): Promise<"created" | "updated" | "skipped"> {
  const { api, repository, pull, token, marker, body, onlyUpdate } = request;

  async function call(path: string, method = "GET", payload?: { body: string }) {
    const response = await fetch(`${api}/repos/${repository}/issues/${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "content-type": "application/json",
        "user-agent": "asyncguard",
      },
      body: payload && JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`GitHub answered ${response.status} ${response.statusText}`);
    return response.json();
  }

  let existing: Comment | undefined;
  for (let page = 1; !existing; page++) {
    const comments = (await call(`${pull}/comments?per_page=100&page=${page}`)) as Comment[];
    // Only a bot's comment is ours. A person may quote the marker.
    existing = comments.find((c) => c.user?.type === "Bot" && c.body?.startsWith(marker));
    if (comments.length < 100) break;
  }

  if (existing) {
    await call(`comments/${existing.id}`, "PATCH", { body });
    return "updated";
  }
  if (onlyUpdate) return "skipped";
  await call(`${pull}/comments`, "POST", { body });
  return "created";
}
