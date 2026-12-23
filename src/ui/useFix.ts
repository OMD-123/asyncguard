import { useEffect, useMemo, useState } from "react";
import type { AiInfo, FixState } from "../check-result.ts";
import { api } from "./api.ts";
import type { Files } from "./model.ts";

interface Run {
  /** The files this run was made for. */
  key: string;
  id?: string;
  state?: FixState;
  error?: string;
  /** Set once the fix was put in the editor: the key of the files then, and what they were before. */
  applied?: { key: string; previous: Files };
}

/** Whether the server can write fixes: the model, or why not. */
export type Ai = AiInfo | "no-key" | "no-server" | undefined;

const keyOf = (before: Files, after: Files) => JSON.stringify([before, after]);

/** Follows one run of the fix agent for the files on screen. It is forgotten when the files change. */
export function useFix(before: Files, after: Files, wanted: boolean, check?: string) {
  const key = useMemo(() => keyOf(before, after), [before, after]);
  const [ai, setAi] = useState<Ai>();
  const [run, setRun] = useState<Run>();
  const [asked, setAsked] = useState(0);

  const id = run?.id;
  const finished = run?.state?.status === "done" || run?.state?.status === "failed";

  useEffect(() => {
    if (!wanted) return;
    api.health().then(
      (health) => setAi(health.ai ?? "no-key"),
      () => setAi("no-server"),
    );
  }, [wanted, asked]);

  useEffect(() => {
    if (!id || finished) return;
    const timer = setInterval(() => {
      api.fixStatus(id).then(
        (state) => setRun((now) => (now?.id === id ? { ...now, state } : now)),
        (error: Error) => setRun((now) => (now?.id === id ? { key: now.key, error: error.message } : now)),
      );
    }, 1500);
    return () => clearInterval(timer);
  }, [id, finished]);

  const current = run && (run.key === key || run.applied?.key === key) ? run : undefined;

  return {
    ai,
    run: current,
    recheck: () => setAsked((n) => n + 1),
    async start() {
      setRun({ key });
      try {
        const state = await api.fix(check ? { check } : { before, after });
        setRun({ key, id: state.id, state });
      } catch (error) {
        setRun({ key, error: (error as Error).message });
      }
    },
    /** Records that the editor now holds the fixed files. */
    applied(files: Files) {
      setRun((now) => now && { ...now, applied: { key: keyOf(before, { ...after, ...files }), previous: after } });
    },
    forget: () => setRun(undefined),
  };
}

export type Fix = ReturnType<typeof useFix>;
