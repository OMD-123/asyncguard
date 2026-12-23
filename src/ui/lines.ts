export interface Line {
  type: "same" | "add" | "del";
  text: string;
  /** Line number in the new file, or in the old file for a removed line. */
  number: number;
}

const split = (text: string) => (text === "" ? [] : text.replace(/\n$/, "").split("\n"));

/** The lines of two versions of a file, merged the way a diff shows them. */
export function diffLines(before: string, after: string): Line[] {
  const a = split(before);
  const b = split(after);
  const plain = () => b.map((text, i): Line => ({ type: "same", text, number: i + 1 }));
  if (before === after || a.length * b.length > 4_000_000) return plain();

  // common[i][j]: how many lines a from i and b from j share, in order.
  const width = b.length + 1;
  const common = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i * width + j] =
        a[i] === b[j]
          ? common[(i + 1) * width + j + 1]! + 1
          : Math.max(common[(i + 1) * width + j]!, common[i * width + j + 1]!);
    }
  }

  const out: Line[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push({ type: "same", text: b[j]!, number: j + 1 });
      i++;
      j++;
    } else if (i < a.length && (j === b.length || common[(i + 1) * width + j]! >= common[i * width + j + 1]!)) {
      out.push({ type: "del", text: a[i]!, number: i + 1 });
      i++;
    } else {
      out.push({ type: "add", text: b[j]!, number: j + 1 });
      j++;
    }
  }
  return out;
}
