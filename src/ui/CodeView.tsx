import type { Finding, Level } from "../core/types.ts";
import { Editor } from "../Editor.tsx";
import { levels, place } from "./project/check.ts";
import type { Files } from "./project/sample.ts";

/** Lines of one file that a finding points at, or that declare or read a field it is about. */
function marks(text: string, file: string, findings: Finding[], atLocation: boolean) {
  const found = new Map<number, Level>();
  const lines = text.split("\n");
  const mark = (line: number, level: Level) => {
    const current = found.get(line);
    if (!current || levels.indexOf(level) < levels.indexOf(current)) found.set(line, level);
  };

  for (const finding of findings) {
    const spot = place(finding.location);
    if (atLocation && spot?.file === file) mark(spot.line, finding.level);
    const name = finding.path.split(/[.[]/).pop();
    if (!name || !/^\w+$/.test(name)) continue;
    const uses = new RegExp(`(^\\s*${name}\\??\\s*:|job\\.data\\.${name}\\b)`);
    lines.forEach((line, i) => uses.test(line) && mark(i + 1, finding.level));
  }
  return found;
}

interface Props {
  before: Files;
  after: Files;
  file: string;
  onFile: (file: string) => void;
  onEdit: (side: "before" | "after", text: string) => void;
  findings: Finding[];
  selected?: Finding;
}

export function CodeView({ before, after, file, onFile, onEdit, findings, selected }: Props) {
  const names = Object.keys(after);
  const active = names.includes(file) ? file : names[0]!;
  const spot = place(selected?.location);

  return (
    <div className="code-view">
      <div className="files" role="group" aria-label="Files">
        {names.map((name) => (
          <button key={name} type="button" aria-pressed={name === active} onClick={() => onFile(name)}>
            {name}
            {before[name] !== after[name] && <i className="changed" title="Changed" />}
          </button>
        ))}
      </div>
      <div className="editors">
        <Editor
          side="before"
          file={active}
          hint="deployed"
          value={before[active] ?? ""}
          onChange={(text) => onEdit("before", text)}
          marks={marks(before[active] ?? "", active, findings, false)}
          errors={[]}
        />
        <Editor
          side="after"
          file={active}
          hint="your change"
          value={after[active] ?? ""}
          onChange={(text) => onEdit("after", text)}
          marks={marks(after[active] ?? "", active, findings, true)}
          highlight={spot?.file === active ? spot.line : undefined}
          errors={[]}
        />
      </div>
      <p className="muted">
        Edit either side and the map updates. These files are a sample; to check your own repository, use the command line
        or the GitHub Action.
      </p>
    </div>
  );
}
