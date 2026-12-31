// The places where a student's text repeats the text of their own earlier work
// (ED-NOV-05-SRV). A place is a run of the same words, at least
// OWN_REUSE_MIN_WORDS long, inside one block of either text. Case, punctuation,
// spacing and invisible characters make no difference. The result is places
// only: no share, no count of words and no grade of likeness exists here, so
// none can reach an answer. Pure and deterministic: no I/O and no identity.

/** The shortest run of the same words that is a place. */
export const OWN_REUSE_MIN_WORDS = 12;
/** The most words of one text; a longer one is not compared. */
export const OWN_REUSE_MAX_WORDS = 100_000;
/** The most places of one result, the first ones of the current text. */
export const OWN_REUSE_MAX_PLACES = 200;
/** The most places of the earlier text tried for one start; the first ones. */
const MAX_CANDIDATES = 8;

/** Part of one block: its index and UTF-16 offsets in its text, `end` exclusive. */
export type OwnReuseSpan = {
  readonly block: number;
  readonly start: number;
  readonly end: number;
};

export type OwnReusePlace = {
  readonly current: OwnReuseSpan;
  readonly earlier: OwnReuseSpan;
};

export type OwnReuseResult =
  | {
      readonly status: "ok";
      /** In the order of the current text; no two share a word of it. */
      readonly places: readonly OwnReusePlace[];
      /** True when the current text has more places than the answer holds. */
      readonly more: boolean;
    }
  | { readonly status: "too_large" };

// Soft hyphens and zero-width characters inside a word do not split it.
const WORD = /[\p{L}\p{N}\p{M}]+(?:[\u00AD\u200B-\u200D\u2060\uFEFF]+[\p{L}\p{N}\p{M}]+)*/gu;
const INVISIBLE = /[\u00AD\u200B-\u200D\u2060\uFEFF]/gu;

type Word = OwnReuseSpan & { readonly id: number };

/** The words of the blocks, each with a number that is the same for the same word; null when too many. */
function wordsOf(blocks: readonly string[], ids: Map<string, number>): Word[] | null {
  const words: Word[] = [];
  for (const [block, text] of blocks.entries()) {
    for (const { 0: raw, index: start } of text.matchAll(WORD)) {
      if (words.length === OWN_REUSE_MAX_WORDS) return null;
      const key = raw.replace(INVISIBLE, "").normalize("NFKC").toLowerCase();
      let id = ids.get(key);
      if (id === undefined) ids.set(key, (id = ids.size));
      words.push({ id, block, start, end: start + raw.length });
    }
  }
  return words;
}

/** The key of the shortest place that starts at `at`; null when its block ends before it does. */
function windowAt(words: readonly Word[], at: number): string | null {
  const last = words[at + OWN_REUSE_MIN_WORDS - 1];
  if (last === undefined || last.block !== words[at]!.block) return null;
  let key = "";
  for (let i = at; i < at + OWN_REUSE_MIN_WORDS; i++) key += `${words[i]!.id} `;
  return key;
}

/** How many words are the same from `a` and from `b` on, inside one block of each. */
function runLength(
  current: readonly Word[],
  a: number,
  earlier: readonly Word[],
  b: number,
): number {
  const { block: inCurrent } = current[a]!;
  const { block: inEarlier } = earlier[b]!;
  let length = 0;
  for (;;) {
    const one = current[a + length];
    const other = earlier[b + length];
    if (one?.block !== inCurrent || other?.block !== inEarlier || one.id !== other.id) {
      return length;
    }
    length += 1;
  }
}

const spanOf = (words: readonly Word[], at: number, length: number): OwnReuseSpan => ({
  block: words[at]!.block,
  start: words[at]!.start,
  end: words[at + length - 1]!.end,
});

/**
 * The places of `current` (the texts of its blocks, in order) that repeat
 * `earlier`. From the start of the current text on, each place is the longest
 * run found at its first word; the search goes on after its last word.
 */
export function findOwnReuse(
  current: readonly string[],
  earlier: readonly string[],
): OwnReuseResult {
  const ids = new Map<string, number>();
  const before = wordsOf(earlier, ids);
  const now = before === null ? null : wordsOf(current, ids);
  if (before === null || now === null) return { status: "too_large" };

  const starts = new Map<string, number[]>();
  for (let at = 0; at < before.length; at++) {
    const key = windowAt(before, at);
    if (key === null) continue;
    const known = starts.get(key);
    if (known === undefined) starts.set(key, [at]);
    else if (known.length < MAX_CANDIDATES) known.push(at);
  }

  const places: OwnReusePlace[] = [];
  let at = 0;
  while (at < now.length) {
    const key = windowAt(now, at);
    const candidates = key === null ? undefined : starts.get(key);
    if (candidates === undefined) {
      at += 1;
      continue;
    }
    if (places.length === OWN_REUSE_MAX_PLACES) return { status: "ok", places, more: true };
    let from = candidates[0]!;
    let length = 0;
    for (const candidate of candidates) {
      const run = runLength(now, at, before, candidate);
      if (run > length) [from, length] = [candidate, run];
    }
    places.push({ current: spanOf(now, at, length), earlier: spanOf(before, from, length) });
    at += length;
  }
  return { status: "ok", places, more: false };
}
