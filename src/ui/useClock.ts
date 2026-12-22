import { useReducedMotion } from "motion/react";
import { useEffect, useState } from "react";

/**
 * Steps through sample jobs. Job `i` is running at tick `i + 1` and done after it.
 * A new key, or `replay`, starts again.
 */
export function useClock(length: number, key: string) {
  const reduced = useReducedMotion();
  const [run, setRun] = useState(0);
  const full = `${run}|${key}`;
  const [clock, setClock] = useState({ key: full, tick: 0 });
  const end = length + 1;
  const tick = reduced ? end : clock.key === full ? clock.tick : 0;

  useEffect(() => {
    if (reduced || tick >= end) return;
    const timer = setTimeout(() => setClock({ key: full, tick: tick + 1 }), tick === 0 ? 500 : 800);
    return () => clearTimeout(timer);
  }, [full, tick, end, reduced]);

  return { tick, reduced: !!reduced, replay: () => setRun((n) => n + 1) };
}
