import { AnimatePresence, motion } from "motion/react";
import { Fragment, useEffect, useRef, useState, type KeyboardEvent } from "react";

export interface Command {
  id: string;
  group: string;
  label: string;
  /** Said quietly on the right. */
  hint?: string;
  run: () => void;
}

interface Props {
  open: boolean;
  onClose: () => void;
  commands: Command[];
}

export function Palette({ open, onClose, commands }: Props) {
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="veil"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.12 }}
          onMouseDown={(e) => e.target === e.currentTarget && onClose()}
        >
          <Box onClose={onClose} commands={commands} />
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function Box({ onClose, commands }: Omit<Props, "open">) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);

  const words = query.toLowerCase().split(/\s+/);
  const found = commands.filter((c) => words.every((w) => `${c.group} ${c.label}`.toLowerCase().includes(w)));
  const active = Math.min(index, Math.max(found.length - 1, 0));

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    input.current?.focus();
    return () => previous?.focus();
  }, []);

  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active]);

  function choose(command: Command | undefined) {
    if (!command) return;
    onClose();
    command.run();
  }

  function keys(event: KeyboardEvent) {
    if (event.key === "Escape") onClose();
    else if (event.key === "Enter") choose(found[active]);
    else if (event.key === "ArrowDown") setIndex((active + 1) % Math.max(found.length, 1));
    else if (event.key === "ArrowUp") setIndex((active - 1 + found.length) % Math.max(found.length, 1));
    else if (event.key !== "Tab") return;
    event.preventDefault();
  }

  return (
    <motion.div
      className="palette"
      role="dialog"
      aria-modal="true"
      aria-label="Commands"
      initial={{ y: -8 }}
      animate={{ y: 0 }}
      exit={{ y: -4 }}
      transition={{ duration: 0.12 }}
    >
      <input
        ref={input}
        value={query}
        placeholder="Jump to a file, switch view or run an action"
        role="combobox"
        aria-expanded="true"
        aria-controls="commands"
        aria-activedescendant={found[active] ? `command-${found[active].id}` : undefined}
        onChange={(e) => {
          setQuery(e.target.value);
          setIndex(0);
        }}
        onKeyDown={keys}
      />
      <ul id="commands" role="listbox" ref={list}>
        {found.map((command, i) => (
          <Fragment key={command.id}>
            {command.group !== found[i - 1]?.group && (
              <li className="group" role="presentation">
                {command.group}
              </li>
            )}
            <li
              id={`command-${command.id}`}
              role="option"
              aria-selected={i === active}
              onMouseMove={() => setIndex(i)}
              onClick={() => choose(command)}
            >
              <span>{command.label}</span>
              {command.hint && <small>{command.hint}</small>}
            </li>
          </Fragment>
        ))}
        {found.length === 0 && <li className="none">No command matches.</li>}
      </ul>
    </motion.div>
  );
}
