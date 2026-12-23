import { useDeferredValue, useEffect, useMemo, useState } from "react";
import type { CheckRecord } from "./check-result.ts";
import type { Finding } from "./core/types.ts";
import { toMarkdown } from "./text.ts";
import { api } from "./ui/api.ts";
import { Canvas } from "./ui/Canvas.tsx";
import { GitHubDialog, History, NewCheck } from "./ui/Dialogs.tsx";
import { FixCard } from "./ui/FixCard.tsx";
import { Focus } from "./ui/Focus.tsx";
import { Header, lenses, type Lens } from "./ui/Header.tsx";
import { Landing } from "./ui/Landing.tsx";
import { build, type Files } from "./ui/model.ts";
import { Palette, type Command } from "./ui/Palette.tsx";
import { Panel, type Tab } from "./ui/Panel.tsx";
import { check, place, sampleRuns, type Mode, type Result } from "./ui/project/check.ts";
import { deployed, scenarios } from "./ui/project/sample.ts";
import { Ribbon } from "./ui/Ribbon.tsx";
import { useClock } from "./ui/useClock.ts";
import { useFix } from "./ui/useFix.ts";

const STORAGE_KEY = "asyncguard.project";
const THEME_KEY = "asyncguard.theme";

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

function loadTheme(): "dark" | "light" {
  try {
    return localStorage.getItem(THEME_KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

const same = (a: Files, b: Files) => Object.keys(b).every((name) => a[name] === b[name]);

/** The address bar holds the view and, for a repository check, which one. */
interface Route {
  view: Lens | "home";
  check?: string;
}

function readRoute(): Route {
  const [, id, view] = /^#\/(?:check\/([0-9a-f-]{36})\/?)?(canvas|ribbon|focus)?/.exec(location.hash) ?? [];
  return { view: (view as Lens | undefined) ?? (id ? "canvas" : "home"), ...(id ? { check: id } : {}) };
}

const hashOf = ({ view, check }: Route) =>
  check ? `#/check/${check}/${view === "home" ? "canvas" : view}` : view === "home" ? "#/" : `#/${view}`;

/** What is picked for the replay. Anything left out follows the most serious finding. */
interface Choice {
  job?: string;
  mode?: Mode;
  run?: number;
}

export function App() {
  const [route, setRoute] = useState(readRoute);
  const [project, setProject] = useState(loadProject);
  const [record, setRecord] = useState<CheckRecord>();
  const [failure, setFailure] = useState<string>();
  const [theme, setTheme] = useState(loadTheme);
  const [panel, setPanel] = useState<Tab | undefined>(() => (window.innerWidth >= 1100 ? "report" : undefined));
  const [dialog, setDialog] = useState<"new" | "history" | "github">();
  const [palette, setPalette] = useState(false);
  const [file, setFile] = useState("jobs.ts");
  const [spot, setSpot] = useState<string>();
  const [choice, setChoice] = useState<Choice>({});
  const [copy, setCopy] = useState("Copy report");

  const { view } = route;
  const saved = route.check && record?.id === route.check ? record.result : undefined;
  const loading = !!route.check && !saved;

  const input = useDeferredValue(project);
  const sample = useMemo(() => check(input.before, input.after), [input]);
  const result: Result = saved ?? sample;
  const files: Project = saved ?? input;
  const desk = useMemo(() => build(result, files.before, files.after), [result, files.before, files.after]);

  const attention = result.findings.filter((f) => f.level !== "safe");
  const job =
    choice.job && result.jobs.includes(choice.job) ? choice.job : (attention[0]?.job ?? result.jobs[0]);
  const about = result.findings.filter((f) => f.job === job && f.level === "breaking");
  const mode: Mode =
    choice.mode ?? (about.length > 0 && about.every((f) => f.direction === "new-jobs") ? "new" : "waiting");
  const runs = useMemo(() => sampleRuns(result.contracts.find((c) => c.job === job)), [result, job])[mode];
  const clock = useClock(runs.length, `${panel}|${job}|${mode}|${JSON.stringify(runs)}`);
  const current = scenarios.find((s) => same(input.before, deployed) && same(input.after, s.files));
  const unsafe = !loading && result.verdict === "unsafe";
  const fix = useFix(files.before, files.after, unsafe, route.check);
  const fixable = unsafe || !!fix.run;
  const applyFix = route.check
    ? undefined
    : (changed: Files) => {
        setProject((p) => ({ ...p, after: { ...p.after, ...changed } }));
        setSpot(undefined);
        setChoice({});
      };
  const shownFile = desk.sheets.some((s) => s.file === file) ? file : (desk.sheets.find((s) => s.changed)?.file ?? desk.sheets[0]?.file ?? "");

  function go(next: Route) {
    if (hashOf(next) !== location.hash) history.pushState(null, "", hashOf(next));
    setRoute(next);
  }

  useEffect(() => {
    const back = () => setRoute(readRoute());
    window.addEventListener("popstate", back);
    window.addEventListener("hashchange", back);
    return () => {
      window.removeEventListener("popstate", back);
      window.removeEventListener("hashchange", back);
    };
  }, []);

  useEffect(() => {
    const id = route.check;
    setFailure(undefined);
    if (!id || record?.id === id) return;
    let wanted = true;
    api.get(id).then(
      (found) => {
        if (!wanted) return;
        if (found.result) setRecord(found);
        else setFailure(found.error ?? "This check has not finished yet. Open it from the history later.");
      },
      (error: Error) => wanted && setFailure(error.message),
    );
    return () => {
      wanted = false;
    };
  }, [route.check, record?.id]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(project));
    } catch {
      // Not saving is acceptable.
    }
  }, [project]);

  useEffect(() => setCopy("Copy report"), [result]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // Not saving is acceptable.
    }
  }, [theme]);

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (event.ctrlKey || event.metaKey) {
        if (key === "k") setPalette((open) => !open);
        else if (key === "b") setPanel((tab) => (tab ? undefined : "report"));
        else return;
        event.preventDefault();
        return;
      }
      if (event.altKey || (event.target as HTMLElement).closest("input, textarea, select, dialog")) return;
      const lens = lenses[Number(event.key) - 1];
      if (!lens) return;
      // Otherwise the view button clicked before keeps its ring and looks selected.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      go({ ...readRoute(), view: lens.id });
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);

  function openSample(id: string) {
    const scenario = scenarios.find((s) => s.id === id);
    if (!scenario) return;
    setProject({ before: deployed, after: scenario.files });
    setFile(Object.keys(scenario.files).find((name) => deployed[name] !== scenario.files[name]) ?? "jobs.ts");
    setSpot(undefined);
    setChoice({});
    setDialog(undefined);
    go({ view: view === "home" ? "canvas" : view });
  }

  function openCheck(found: CheckRecord | string) {
    if (typeof found !== "string") setRecord(found);
    setSpot(undefined);
    setChoice({});
    setDialog(undefined);
    setPanel("report");
    go({ view: "canvas", check: typeof found === "string" ? found : found.id });
  }

  function openFile(name: string) {
    setFile(name);
    setSpot(undefined);
    go({ ...route, view: "focus" });
  }

  function showFinding(finding: Finding) {
    setChoice({ job: finding.job, mode: finding.direction === "new-jobs" ? "new" : "waiting" });
    const found = place(finding.location);
    if (found) setFile(found.file);
    setSpot(finding.location);
    go({ ...route, view: "focus" });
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
    ...desk.sheets.map((s) => ({
      id: `file-${s.file}`,
      group: "Files",
      label: s.file,
      hint: s.about,
      run: () => openFile(s.file),
    })),
    ...lenses.map((lens, i) => ({
      id: `view-${lens.id}`,
      group: "Views",
      label: lens.label,
      hint: String(i + 1),
      run: () => go({ ...route, view: lens.id }),
    })),
    ...attention.map((f) => ({
      id: `finding-${f.id}`,
      group: "Problems",
      label: f.title.replaceAll("`", ""),
      run: () => showFinding(f),
    })),
    ...scenarios.map((s) => ({
      id: `scenario-${s.id}`,
      group: "Sample changes",
      label: s.label,
      run: () => openSample(s.id),
    })),
    ...(unsafe && typeof fix.ai === "object"
      ? [{ id: "fix", group: "Actions", label: "Fix with AI", run: () => (setPanel("report"), go({ ...route, view: view === "home" ? "canvas" : view }), void fix.start()) }]
      : []),
    { id: "new", group: "Actions", label: "Check a GitHub repository", run: () => setDialog("new") },
    { id: "history", group: "Actions", label: "History of checks", run: () => setDialog("history") },
    { id: "replay", group: "Actions", label: "Replay sample jobs", run: () => (setPanel("replay"), go({ ...route, view: view === "home" ? "canvas" : view })) },
    { id: "copy", group: "Actions", label: "Copy the report as Markdown", run: copyReport },
    { id: "github", group: "Actions", label: "Run it on every pull request", run: () => setDialog("github") },
    { id: "theme", group: "Actions", label: "Switch between light and dark", run: () => setTheme(theme === "dark" ? "light" : "dark") },
    { id: "reset", group: "Actions", label: "Reset the sample project", run: () => openSample("rename") },
  ];

  return (
    <div className={view === "home" ? "app" : "app workspace"}>
      <Header
        view={view}
        onView={(next) => go(next === "home" ? { view: "home" } : { ...route, view: next })}
        project={{
          sample: current?.id,
          check: route.check ? (saved ? `${record!.repo}, ${record!.label}` : "Repository check") : undefined,
        }}
        onSample={openSample}
        onSearch={() => setPalette(true)}
        onHistory={() => setDialog("history")}
        theme={theme}
        onTheme={() => setTheme(theme === "dark" ? "light" : "dark")}
        panel={!!panel}
        onPanel={() => setPanel(panel ? undefined : "report")}
        onNew={() => setDialog("new")}
      />

      {view === "home" ? (
        <Landing onSample={openSample} onNew={() => setDialog("new")} onGitHub={() => setDialog("github")} />
      ) : loading ? (
        <main className="waiting" role="status">
          <p>{failure ?? "Opening the check…"}</p>
          {failure && (
            <button type="button" className="btn" onClick={() => go({ view: "canvas" })}>
              Go to the sample
            </button>
          )}
        </main>
      ) : (
        <div className="work">
          <main>
            {desk.sheets.length === 0 ? (
              <p className="nothing">No BullMQ queues were found in this check.</p>
            ) : view === "canvas" ? (
              <Canvas key={route.check ?? "sample"} sheets={desk.sheets} threads={desk.threads} onOpen={openFile} />
            ) : view === "ribbon" ? (
              <Ribbon
                sheets={desk.sheets}
                threads={desk.threads}
                before={files.before}
                after={files.after}
                findings={result.findings}
                onOpen={openFile}
              />
            ) : (
              <Focus
                sheets={desk.sheets}
                threads={desk.threads}
                before={route.check ? files.before : project.before}
                after={route.check ? files.after : project.after}
                findings={result.findings}
                file={shownFile}
                location={spot}
                onFile={openFile}
                onFinding={showFinding}
                onEdit={
                  route.check
                    ? undefined
                    : (side, name, text) => {
                        setProject((p) => ({ ...p, [side]: { ...p[side], [name]: text } }));
                        setSpot(undefined);
                        setChoice({});
                      }
                }
              />
            )}
          </main>
          {panel && (
            <Panel
              tab={panel}
              onTab={setPanel}
              onClose={() => setPanel(undefined)}
              result={result}
              onFinding={showFinding}
              fix={fixable && <FixCard fix={fix} after={saved?.forFix?.after ?? files.after} onApply={applyFix} />}
              copy={copy}
              onCopy={copyReport}
              replay={{
                job,
                jobs: result.jobs,
                onJob: (name) => setChoice({ job: name }),
                mode,
                onMode: (value) => setChoice({ ...choice, job, mode: value }),
                runs,
                tick: clock.tick,
                onReplay: clock.replay,
                picked: choice.run,
                onPick: (run) => setChoice({ ...choice, job, mode, run }),
              }}
            />
          )}
        </div>
      )}

      <Palette open={palette} onClose={() => setPalette(false)} commands={commands} />
      {dialog === "new" && <NewCheck onClose={() => setDialog(undefined)} onDone={openCheck} onSample={openSample} />}
      {dialog === "history" && <History onClose={() => setDialog(undefined)} onOpen={openCheck} />}
      {dialog === "github" && <GitHubDialog onClose={() => setDialog(undefined)} />}
    </div>
  );
}
