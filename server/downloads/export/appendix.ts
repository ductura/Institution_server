/** Numbering of appendix chapters (v5 §2.23): "Prilog A", and "A.1" below it. */
export function appendixNumberer(label: string) {
  let chapters = 0;
  let letter = "";
  const counters = [0, 0];
  /** The number of a heading in an appendix; `undefined` for a heading outside one. */
  return (level: 1 | 2 | 3, appendix: boolean): string | undefined => {
    if (level === 1) {
      counters.fill(0);
      letter = appendix ? lettersOf(++chapters) : "";
      return appendix ? `${label} ${letter}` : undefined;
    }
    if (!letter) return undefined;
    counters[level - 2] = (counters[level - 2] ?? 0) + 1;
    counters.fill(0, level - 1);
    return [letter, ...counters.slice(0, level - 1)].join(".");
  };
}

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** A, B, … Z, AA, AB, …: as the columns of a sheet. */
function lettersOf(index: number): string {
  let out = "";
  for (let left = index; left > 0; left = Math.floor((left - 1) / 26)) {
    out = ALPHABET.charAt((left - 1) % 26) + out;
  }
  return out;
}
