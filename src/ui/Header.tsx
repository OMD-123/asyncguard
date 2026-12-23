import { Icon } from "./icons.tsx";
import { scenarios } from "./project/sample.ts";

export type Lens = "canvas" | "ribbon" | "focus";
export const lenses: { id: Lens; label: string }[] = [
  { id: "canvas", label: "Canvas" },
  { id: "ribbon", label: "Ribbon" },
  { id: "focus", label: "Focus" },
];

interface Props {
  view: Lens | "home";
  onView: (view: Lens | "home") => void;
  /** The sample on screen, "edited", or the name of a repository check. */
  project: { sample?: string; check?: string };
  onSample: (id: string) => void;
  onSearch: () => void;
  onHistory: () => void;
  theme: "dark" | "light";
  onTheme: () => void;
  panel: boolean;
  onPanel: () => void;
  onNew: () => void;
}

export function Header(props: Props) {
  const { view, project } = props;
  return (
    <header className="bar">
      <button type="button" className="brand" onClick={() => props.onView("home")}>
        <Icon name="shield" size={19} />
        AsyncGuard
      </button>

      <nav aria-label="Views">
        {lenses.map((lens) => (
          <button key={lens.id} type="button" aria-current={view === lens.id} onClick={() => props.onView(lens.id)}>
            {lens.label}
          </button>
        ))}
        {view !== "home" && (
          <select
            aria-label="Project"
            value={project.check ? "check" : (project.sample ?? "edited")}
            onChange={(e) => props.onSample(e.target.value)}
          >
            {project.check && <option value="check">{project.check}</option>}
            {!project.check && !project.sample && <option value="edited">Sample, edited</option>}
            <optgroup label="Sample changes">
              {scenarios.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </optgroup>
          </select>
        )}
      </nav>

      <div className="tools">
        <button type="button" className="icon search" onClick={props.onSearch} aria-label="Search and commands">
          <Icon name="search" size={16} />
          <kbd>Ctrl K</kbd>
        </button>
        <button type="button" className="icon" onClick={props.onHistory} aria-label="History of checks">
          <Icon name="clock" size={16} />
        </button>
        <button
          type="button"
          className="icon"
          onClick={props.onTheme}
          aria-label={props.theme === "dark" ? "Use the light theme" : "Use the dark theme"}
        >
          <Icon name={props.theme === "dark" ? "sun" : "moon"} size={16} />
        </button>
        {view !== "home" && (
          <button type="button" className="btn" aria-pressed={props.panel} onClick={props.onPanel}>
            <Icon name="panel" size={15} /> Report
          </button>
        )}
        <button type="button" className="btn primary" onClick={props.onNew}>
          <Icon name="plus" size={15} /> New check
        </button>
      </div>
    </header>
  );
}
