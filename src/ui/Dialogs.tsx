import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { CheckRecord, CheckSummary } from "../check-result.ts";
import { api } from "./api.ts";
import { GitHubView } from "./GitHubView.tsx";
import { Icon } from "./icons.tsx";
import { scenarios } from "./project/sample.ts";
import { answers } from "./words.ts";

function Dialog({ title, onClose, side, children }: { title: string; onClose: () => void; side?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = ref.current!;
    element.showModal();
    // showModal focuses the close button, so the field that should have it asks by name.
    element.querySelector<HTMLElement>("[data-focus]")?.focus();
    return () => element.close();
  }, []);

  return (
    <dialog
      ref={ref}
      className={side ? "drawer" : "modal"}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div>
        <header>
          <h2>{title}</h2>
          <button type="button" className="icon" onClick={onClose} aria-label="Close">
            <Icon name="cross" size={16} />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

interface NewProps {
  onClose: () => void;
  onDone: (check: CheckRecord) => void;
  onSample: (id: string) => void;
}

/** Asks for a repository, then follows the check while the server works on it. */
export function NewCheck({ onClose, onDone, onSample }: NewProps) {
  const [form, setForm] = useState({ source: "", base: "", head: "", folder: "" });
  const [stage, setStage] = useState<string>();
  const [error, setError] = useState<string>();
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  async function run(event: FormEvent) {
    event.preventDefault();
    setError(undefined);
    setStage("Sending the request");
    try {
      const created = await api.create(form);
      while (open.current) {
        const check = await api.get(created.id);
        if (!open.current) return;
        if (check.status === "done") return onDone(check);
        if (check.status === "failed") throw new Error(check.error);
        setStage(check.stage ?? "Waiting in line");
        await new Promise((resume) => setTimeout(resume, 1200));
      }
    } catch (caught) {
      if (!open.current) return;
      setStage(undefined);
      setError(message(caught));
    }
  }

  const field = (name: keyof typeof form, label: string, placeholder: string) => (
    <label>
      <span>{label}</span>
      <input
        value={form[name]}
        placeholder={placeholder}
        onChange={(e) => setForm({ ...form, [name]: e.target.value })}
        required={name === "source"}
        disabled={!!stage}
        data-focus={name === "source" || undefined}
        spellCheck={false}
      />
    </label>
  );

  return (
    <Dialog title="New check" onClose={onClose}>
      <form onSubmit={run}>
        {field("source", "GitHub repository or pull request", "https://github.com/owner/repo/pull/12")}
        <div className="row">
          {field("base", "Deployed branch or commit", "main")}
          {field("head", "Your branch or commit", "my-change")}
        </div>
        {field("folder", "Folder, for a large repository", "services/api")}
        <p className="hint">
          Only public repositories. Leave the branches empty to check the last commit. None of the code is run.
        </p>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="submit">
          {stage && (
            <span role="status">
              <i className="spinner" /> {stage}
            </span>
          )}
          <button type="submit" className="btn primary" disabled={!!stage}>
            Run the check
          </button>
        </div>
      </form>
      <div className="quick">
        <span>Or try a sample change</span>
        {scenarios.map((s) => (
          <button key={s.id} type="button" className="btn small" onClick={() => onSample(s.id)}>
            {s.label}
          </button>
        ))}
      </div>
    </Dialog>
  );
}

const when = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function History({ onClose, onOpen }: { onClose: () => void; onOpen: (id: string) => void }) {
  const [checks, setChecks] = useState<CheckSummary[]>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    api.list().then(setChecks, (caught) => setError(message(caught)));
  }, []);

  async function remove(id: string) {
    try {
      await api.remove(id);
      setChecks((all) => all?.filter((c) => c.id !== id));
    } catch (caught) {
      setError(message(caught));
    }
  }

  return (
    <Dialog title="History" onClose={onClose} side>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {checks?.length === 0 && <p className="hint">No checks yet. Your checks of GitHub repositories are listed here.</p>}
      <ul className="history">
        {checks?.map((check) => (
          <li key={check.id}>
            <button type="button" disabled={check.status !== "done"} onClick={() => onOpen(check.id)}>
              <strong>{check.repo}</strong>
              <span>{check.label}</span>
              <small>{when.format(new Date(check.createdAt))}</small>
              <em className={check.verdict ? answers[check.verdict].state : check.status === "failed" ? "breaking" : "pending"}>
                {check.verdict ? answers[check.verdict].title : check.status === "failed" ? check.error : "Running"}
              </em>
            </button>
            <button type="button" className="icon" onClick={() => remove(check.id)} aria-label={`Delete ${check.repo}, ${check.label}`}>
              <Icon name="trash" size={15} />
            </button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

export function GitHubDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title="Run it on every pull request" onClose={onClose}>
      <GitHubView />
    </Dialog>
  );
}
