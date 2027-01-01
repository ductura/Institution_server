/** Numbering of appendix chapters (v5 §2.29): "Prilog A", and "A.1" below it. */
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

/** Whether a heading is in a chapter without a number (v5 §2.37): every heading goes through it. */
export function unnumberedChapters() {
  let inside = false;
  return (level: 1 | 2 | 3, unnumbered: boolean): boolean => {
    if (level === 1) inside = unnumbered;
    return inside;
  };
}

/**
 * The highest level any numbered chapter of the work has. As the editor counts (EDF-3): a work
 * whose chapters are level 2 is numbered "1", "2", not "0.1", "0.2". Appendices have their own
 * letters and chapters without a number have none.
 */
export function topChapterLevel(
  nodes: readonly {
    readonly type: string;
    readonly level?: unknown;
    readonly appendix?: unknown;
    readonly unnumbered?: unknown;
  }[],
): number {
  const appendixOf = appendixNumberer("");
  const unnumberedOf = unnumberedChapters();
  let top = 3;
  for (const node of nodes) {
    if (node.type !== "heading") continue;
    const level = node.level as 1 | 2 | 3;
    const appendix = appendixOf(level, node.appendix === true);
    const unnumbered = unnumberedOf(level, node.unnumbered === true);
    if (appendix === undefined && !unnumbered) top = Math.min(top, level);
  }
  return top;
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

/**
 * Numbers of captions: "1", "2" in the work, "A1", "A2" in appendix A (ED-POB-130). `restart` marks
 * the first of its kind on either side of an appendix, where a counting field has to be set anew.
 */
export function captionCounter() {
  let letter = "";
  const counts = new Map<string, number>();
  const last = new Map<string, string>();
  return {
    /** Every heading, with what `appendixNumberer` answered for it. */
    heading(level: 1 | 2 | 3, appendix: string | undefined): void {
      if (level === 1) letter = appendix?.slice(appendix.lastIndexOf(" ") + 1) ?? "";
    },
    next(kind: "table" | "image" | "formula" | "listing") {
      const key = `${letter} ${kind}`;
      const number = (counts.get(key) ?? 0) + 1;
      counts.set(key, number);
      const restart = (last.get(kind) ?? "") !== letter;
      last.set(kind, letter);
      return { text: `${letter}${number}`, letter, number, restart };
    },
  };
}

export type CaptionNumber = ReturnType<ReturnType<typeof captionCounter>["next"]>;
