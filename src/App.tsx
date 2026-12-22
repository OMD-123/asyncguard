import { useReducedMotion } from "motion/react";
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import type { Finding } from "./core/types.ts";
import { toMarkdown } from "./text.ts";
import { CodeView } from "./ui/CodeView.tsx";
import { GitHubView } from "./ui/GitHubView.tsx";
import { queueOf, check, place, sampleRuns, type Mode } from "./ui/project/check.ts";
import { deployed, scenarios, type Files } from "./ui/project/sample.ts";
import { Icon, type IconName } from "./ui/icons.tsx";
import { Inspector } from "./ui/Inspector.tsx";
import { JobsView } from "./ui/JobsView.tsx";
import { MapView } from "./ui/MapView.tsx";
import { Palette, type Command } from "./ui/Palette.tsx";
import { PlanView } from "./ui/PlanView.tsx";
import { River } from "./ui/River.tsx";
import { modes } from "./ui/runs.tsx";
import { Summary, verdicts } from "./ui/Summary.tsx";
import { useClock } from "./ui/useClock.ts";

type View = "map" | "code" | "jobs" | "plan" | "github";

const views: { id: View; label: string; title: string; icon: IconName }[] = [
  { id: "map", label: "Map", title: "Command Center", icon: "map" },
  { id: "code", label: "Code", title: "Code", icon: "code" },
  { id: "jobs", label: "Jobs", title: "Job inspector", icon: "jobs" },
  { id: "plan", label: "Plan", title: "Release plan", icon: "plan" },
  { id: "github", label: "GitHub", title: "GitHub Action", icon: "branch" },
];

const STORAGE_KEY = "asyncguard.project";

interface Project {
  before: Files;
  after: Files;
}

const fresh: Project = { before: deployed, after: scenarios[0]!.files };

function loadProject(): Project {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    const whole = (files: unknown) =>
      !!files && Object.keys(deployed).every((name) => typeof (files as Files)[name] === "string");
    if (whole(saved?.before) && whole(saved?.after)) return saved;
  } catch {
    // Storage can be blocked. The sample is used instead.
  }
  return fresh;
}

const same = (a: Files, b: Files) => Object.keys(b).every((name) => a[name] === b[name]);

/** What is selected. Anything left out follows the most serious finding. */
interface Choice {
  job?: string;
  mode?: Mode;
  node?: string;
  finding?: string;
  run?: number;
}

export function App() {
  const [project, setProject] = useState(loadProject);
  const [view, setView] = useState<View>("map");
  const [choice, setChoice] = useState<Choice>({});
  const [file, setFile] = useState("jobs.ts");
  const [zoom, setZoom] = useState(1);
  const [palette, setPalette] = useState(false);
  const [copy, setCopy] = useState("Copy report");
  const reduced = useReducedMotion();

  const input = useDeferredValue(project);
  const result = useMemo(() => check(input.before, input.after), [input]);
  const checkedAt = useMemo(() => (result ? new Date().toLocaleTimeString([], { hour12: false }) : ""), [result]);

  const attention = result.findings.filter((f) => f.level !== "safe");
  const job =
    choice.job && result.jobs.includes(choice.job) ? choice.job : (attention[0]?.job ?? result.jobs[0]);
  const about = result.findings.filter((f) => f.job === job && f.level === "breaking");
  const mode: Mode =
    choice.mode ?? (about.length > 0 && about.every((f) => f.direction === "new-jobs") ? "new" : "waiting");
  const runs = useMemo(() => sampleRuns(result.contracts.find((c) => c.job === job)), [result, job])[mode];
  const clock = useClock(runs.length, `${job}|${mode}|${JSON.stringify(runs)}`);
  const selected = result.findings.find((f) => f.id === choice.finding);
  const { title, state } = verdicts[result.verdict];
  const current = scenarios.find((s) => same(input.before, deployed) && same(input.after, s.files));

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(project));
    } catch {
      // Not saving is acceptable.
    }
    setCopy("Copy report");
  }, [project]);

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPalette((open) => !open);
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);

  function open(next: View) {
    setView(next);
    window.scrollTo(0, 0);
  }

  function load(next: Project) {
    setProject(next);
    setFile(Object.keys(next.after).find((name) => next.before[name] !== next.after[name]) ?? "jobs.ts");
    setChoice({});
    setZoom(1);
  }

  function selectFinding(finding: Finding) {
    setChoice({
      job: finding.job,
      mode: finding.direction === "new-jobs" ? "new" : "waiting",
      finding: finding.id,
    });
    const spot = place(finding.location);
    if (spot) setFile(spot.file);
  }

  function showCode(name?: string) {
    if (name) setFile(name);
    open("code");
  }

  async function copyReport() {
    try {
      await navigator.clipboard.writeText(toMarkdown({ ...result, errors: [] }));
      setCopy("Copied");
    } catch {
      setCopy("Copy failed");
    }
  }

  const commands: Command[] = [
    ...views.map((v) => ({ id: `view-${v.id}`, group: "Go to", label: v.title, run: () => open(v.id) })),
    ...scenarios.map((s) => ({
      id: `scenario-${s.id}`,
      group: "Try a change",
      label: s.label,
      run: () => load({ before: deployed, after: s.files }),
    })),
    ...result.findings.map((f) => ({
      id: `finding-${f.id}`,
      group: "Finding",
      label: f.title.replaceAll("`", ""),
      run: () => {
        selectFinding(f);
        open("code");
      },
    })),
    ...(["waiting", "new"] as const).map((value) => ({
      id: `mode-${value}`,
      group: "Replay",
      label: modes[value].label,
      run: () => setChoice({ ...choice, mode: value }),
    })),
    { id: "copy", group: "Report", label: "Copy report as Markdown", run: copyReport },
    { id: "reset", group: "Sample", label: "Reset the sample project", run: () => load(fresh) },
  ];

  const badges: Partial<Record<View, number>> = { plan: attention.length };

  return (
    <div className="app">
      <nav className="rail" aria-label="Views">
        <span className="logo" title="AsyncGuard">
          <Icon name="shield" size={20} />
        </span>
        {views.map((v) => (
          <button key={v.id} type="button" aria-current={view === v.id} onClick={() => open(v.id)}>
            <Icon name={v.icon} size={19} />
            <span>{v.label}</span>
            {!!badges[v.id] && <b className={state}>{badges[v.id]}</b>}
          </button>
        ))}
        <p className="local">
          <i className="dot" /> local
        </p>
      </nav>

      <Summary
        result={result}
        selected={choice.finding}
        onSearch={() => setPalette(true)}
        onFinding={(f) => {
          selectFinding(f);
          if (view === "plan" || view === "github") open("code");
        }}
        onEvidence={() => {
          if (attention[0]) selectFinding(attention[0]);
          open("code");
        }}
      />

      <main className="stage">
        <header className="top">
          <div>
            <h1>
              {views.find((v) => v.id === view)!.title}
              <span className={`tag ${state}`}>{title}</span>
            </h1>
            <p className="sub">
              <i className="dot ok" /> checked in your browser · {checkedAt}
            </p>
          </div>
          <div className="tools">
            {view === "map" && (
              <div className="zoom" role="group" aria-label="Zoom">
                <button type="button" aria-label="Zoom out" onClick={() => setZoom((z) => Math.max(0.6, z - 0.2))}>
                  <Icon name="minus" size={15} />
                </button>
                <span>{Math.round(zoom * 100)}%</span>
                <button type="button" aria-label="Zoom in" onClick={() => setZoom((z) => Math.min(1.8, z + 0.2))}>
                  <Icon name="plus" size={15} />
                </button>
              </div>
            )}
            <button type="button" className="btn square" aria-label="Reset the sample project" title="Reset the sample project" onClick={() => load(fresh)}>
              <Icon name="reset" size={16} />
            </button>
            <button type="button" className="btn" onClick={copyReport}>
              <Icon name="copy" size={14} /> {copy}
            </button>
          </div>
        </header>

        <div className="scenarios" role="group" aria-label="Try a change">
          <span className="label">Try a change</span>
          {scenarios.map((s) => (
            <button
              key={s.id}
              type="button"
              aria-pressed={current?.id === s.id}
              onClick={() => load({ before: deployed, after: s.files })}
            >
              {s.label}
            </button>
          ))}
        </div>

        {result.notes.length > 0 && view !== "plan" && (
          <button type="button" className="banner" onClick={() => open("plan")}>
            {result.notes[0]!.replaceAll("`", "")}
          </button>
        )}

        <div className="view">
          {view === "map" && (
            <MapView
              result={result}
              selected={choice.node}
              queue={job?.split(" / ")[0]}
              zoom={zoom}
              moving={!reduced}
              onSelect={(n) => {
                const first =
                  attention.find((f) => queueOf(f) === n.queue)?.job ??
                  result.jobs.find((j) => j.split(" / ")[0] === n.queue);
                setChoice({ node: n.id, job: first });
              }}
              inspector={(shown) =>
                shown && <Inspector node={shown} result={result} onPlan={() => open("plan")} onCode={showCode} />
              }
            />
          )}
          {view === "code" && (
            <CodeView
              before={project.before}
              after={project.after}
              file={file}
              onFile={setFile}
              onEdit={(side, text) => {
                const name = file in project.after ? file : "jobs.ts";
                setProject((p) => ({ ...p, [side]: { ...p[side], [name]: text } }));
                setChoice({});
              }}
              findings={result.findings}
              selected={selected}
            />
          )}
          {view === "jobs" && (
            <JobsView
              job={job}
              mode={mode}
              runs={runs}
              tick={clock.tick}
              picked={choice.run}
              onPick={(run) => setChoice({ ...choice, job, mode, run })}
            />
          )}
          {view === "plan" && (
            <PlanView
              result={result}
              copy={copy}
              onCopy={copyReport}
              onFinding={(f) => {
                selectFinding(f);
                open("code");
              }}
            />
          )}
          {view === "github" && <GitHubView />}
        </div>
      </main>

      <River
        job={job}
        jobs={result.jobs}
        onJob={(name) => setChoice({ job: name })}
        mode={mode}
        onMode={(value) => setChoice({ ...choice, job, mode: value })}
        runs={runs}
        tick={clock.tick}
        onReplay={clock.replay}
        onOpen={(run) => {
          setChoice({ ...choice, job, mode, run });
          open("jobs");
        }}
      />

      <Palette open={palette} onClose={() => setPalette(false)} commands={commands} />
    </div>
  );
}
