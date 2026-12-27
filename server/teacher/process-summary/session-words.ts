import {
  digestCanonicalDocumentV2,
  type EvidenceSegment,
  type EvidenceStepReplayerV2,
  type JcsJsonValue,
  REVISION_ZERO_JCS,
  REVISION_ZERO_SHA256,
  REVISION_ZERO_V2_JCS,
  REVISION_ZERO_V2_SHA256,
  REVISION_ZERO_V3_JCS,
  REVISION_ZERO_V3_SHA256,
  REVISION_ZERO_V4_JCS,
  REVISION_ZERO_V4_SHA256,
  REVISION_ZERO_V5_JCS,
  REVISION_ZERO_V5_SHA256,
} from "../../domain/index.ts";
import {
  createEditStepsV1OnV2Replayer,
  createEditStepsV1Replayer,
  createEditStepsV3Replayer,
  createEditStepsV4Replayer,
  createEditStepsV5Replayer,
} from "../../external/storage/index.ts";

/**
 * PRIKAZ-RADA-SRV-RIJECI-SESIJE (D-317; Ductus#2063 c.7426646977): the words
 * added and deleted in each session of a text work, raw counts only. Rates,
 * shares and pauses are derived by the client, never here.
 *
 * A word is a run of letters, marks and digits; an apostrophe or a hyphen
 * between two such runs keeps them one word ("tzv.-ne" is two, "e-pošta" one).
 *
 * Counted per segment: the document is replayed from revision 0 with the same
 * step replayers as the reconstruction at submission, and at the end of every
 * segment the words of the top-level blocks it changed are compared with the
 * words of those blocks at its start, as multisets. Sessions are unions of
 * segment spans, so the state at the end of a segment is all a session needs.
 * A word that is new counts as added, one that is gone as deleted; editing a
 * word inside counts one of each, a word moved between the changed blocks
 * counts as neither, and a word typed and removed in one segment as neither.
 *
 * Nothing is guessed. A segment counts only when its replay ends exactly at
 * the hash it records. A session whose start state is not known (a work that
 * does not start at a revision 0 the server writes, a gap the replay cannot
 * cross, a refused step, another format) or that is not reached within the
 * time bound has no counts at all, never partial ones.
 */

/** A session of the summary, `from`/`to` as in `summary.sessions.items`. */
export type SessionSpan = { readonly from: string; readonly to: string };

export type SessionWords = {
  from: string;
  to: string;
  wordsAdded?: number;
  wordsDeleted?: number;
};

/**
 * How long one count may replay, the clock it reads, and how it gives the
 * event loop a turn every `SESSION_WORDS_PAUSE_EVERY` events (tests pass their own).
 */
export type SessionWordsBudget = {
  limitMs: number;
  now: () => number;
  pause?: () => Promise<void>;
};

/** The replay of a details request is bounded; past it counts are left out, never 503. */
export const SESSION_WORDS_BUDGET_MS = 5_000;

/** Events replayed between two turns of the event loop. */
export const SESSION_WORDS_PAUSE_EVERY = 500;

/** Steps and hashes of one event between two turns of the event loop. */
export const SESSION_WORDS_PAUSE_PARTS = 20;

const DEFAULT_BUDGET: SessionWordsBudget = {
  limitMs: SESSION_WORDS_BUDGET_MS,
  now: () => performance.now(),
  pause: () => new Promise<void>((resolve) => setImmediate(resolve)),
};

const WORD = /[\p{L}\p{M}\p{N}]+(?:['’-][\p{L}\p{M}\p{N}]+)*/gu;

/** The words of a text, in order. */
export function wordsOf(text: string): string[] {
  return text.match(WORD) ?? [];
}

/** The ProseMirror node every text replayer's document is or holds. */
type BlockNode = {
  readonly type: { readonly name: string };
  readonly content: { readonly size: number };
  readonly attrs?: Readonly<Record<string, unknown>>;
  textBetween(
    from: number,
    to: number,
    blockSeparator: string,
    leafText: (leaf: BlockNode) => string,
  ): string;
};
type RootNode = {
  readonly childCount: number;
  child(index: number): BlockNode;
};

function rootOf(document: unknown): RootNode {
  const value = document as { doc?: RootNode } & Partial<RootNode>;
  return typeof value.childCount === "number" ? (value as RootNode) : value.doc!;
}

function blocksOf(document: unknown): BlockNode[] {
  const root = rootOf(document);
  const blocks: BlockNode[] = [];
  for (let index = 0; index < root.childCount; index += 1) blocks.push(root.child(index));
  return blocks;
}

/**
 * The text of an atom inside a block. A footnote (document v3 and v4) keeps
 * the text the writer typed in `attrs.text`, so its words count; any other
 * atom (a citation, a cross reference, an inline formula, a line break) is a
 * space, so it never joins the words on its two sides into one.
 */
function leafText(leaf: BlockNode): string {
  const note = leaf.type.name === "footnote" ? leaf.attrs?.["text"] : undefined;
  return typeof note === "string" ? ` ${note} ` : " ";
}

/**
 * The text of a top-level block. A table of document v4 is an atom that keeps
 * its cells in `attrs.rows`, so its words are read from there; another
 * top-level atom (a formula, an image, a page break) has no words.
 */
function textOf(node: BlockNode): string {
  const rows = node.attrs?.["rows"];
  if (Array.isArray(rows)) {
    return rows
      .flat()
      .filter((cell): cell is string => typeof cell === "string")
      .join(" ");
  }
  return node.textBetween(0, node.content.size, " ", leafText);
}

function blockWords(block: BlockNode): string[] {
  return wordsOf(textOf(block));
}

/**
 * Words added and deleted by one change: the blocks only in one of the two
 * documents (an unchanged block is the same node in both), compared as
 * multisets, so a split or a merge of blocks is not a change of words.
 */
export function wordChange(before: unknown, after: unknown): { added: number; deleted: number } {
  const old = blocksOf(before);
  const next = blocksOf(after);
  const nextBlocks = new Set(next);
  const kept = new Set(old.filter((block) => nextBlocks.has(block)));
  const counts = new Map<string, number>();
  for (const block of old)
    if (!kept.has(block))
      for (const word of blockWords(block)) counts.set(word, (counts.get(word) ?? 0) + 1);
  for (const block of next)
    if (!kept.has(block))
      for (const word of blockWords(block)) counts.set(word, (counts.get(word) ?? 0) - 1);
  let added = 0;
  let deleted = 0;
  for (const count of counts.values()) {
    if (count > 0) deleted += count;
    else added -= count;
  }
  return { added, deleted };
}

type Start = { jcs: string; replayer: () => EvidenceStepReplayerV2<unknown> };

/** Revision 0 of each document version and the replayer of its one step format. */
const STARTS: ReadonlyMap<string, Start> = new Map<string, Start>([
  [REVISION_ZERO_SHA256, { jcs: REVISION_ZERO_JCS, replayer: createEditStepsV1Replayer }],
  [REVISION_ZERO_V2_SHA256, { jcs: REVISION_ZERO_V2_JCS, replayer: createEditStepsV1OnV2Replayer }],
  [REVISION_ZERO_V3_SHA256, { jcs: REVISION_ZERO_V3_JCS, replayer: createEditStepsV3Replayer }],
  [REVISION_ZERO_V4_SHA256, { jcs: REVISION_ZERO_V4_JCS, replayer: createEditStepsV4Replayer }],
  [REVISION_ZERO_V5_SHA256, { jcs: REVISION_ZERO_V5_JCS, replayer: createEditStepsV5Replayer }],
] as [string, Start][]);

/** The session that holds a segment: sessions are unions of segment spans. */
export function sessionOf(sessions: readonly SessionSpan[], segment: EvidenceSegment): number {
  const start = Date.parse(segment.observedStartedAt);
  const end = Date.parse(segment.observedEndedAt);
  return sessions.findIndex(
    (session) => Date.parse(session.from) <= start && end <= Date.parse(session.to),
  );
}

/** The counts, and whether the time bound cut them. */
export type SessionWordsTally = { items: SessionWords[]; cutByTime: boolean };

/**
 * Words added and deleted per session, in the order of `sessions`, from the
 * verified segments of one package in chain order. Sessions not counted carry
 * only their span. The time bound is checked before every segment and every
 * event, so one large segment cannot run past it, and the replay gives the
 * event loop a turn every `SESSION_WORDS_PAUSE_EVERY` events.
 */
export async function tallySessionWords(
  segments: readonly EvidenceSegment[],
  sessions: readonly SessionSpan[],
  budget: SessionWordsBudget = DEFAULT_BUDGET,
): Promise<SessionWordsTally> {
  const added = sessions.map(() => 0);
  const deleted = sessions.map(() => 0);
  const known = sessions.map(() => true);
  const reached = sessions.map(() => false);

  const pause = budget.pause ?? (() => Promise.resolve());
  let replayed = 0;
  const startedAt = budget.now();
  let cutByTime = false;
  const inTime = () => {
    if (budget.now() - startedAt <= budget.limitMs) return true;
    cutByTime = true;
    return false;
  };
  const start = STARTS.get(segments[0]?.initialDocumentHash ?? "");
  let replayer: EvidenceStepReplayerV2<unknown> | null = start ? start.replayer() : null;
  let document: unknown = null;
  let hash: string | null = null;
  if (start && replayer) {
    try {
      document = replayer.load(JSON.parse(start.jcs) as JcsJsonValue);
      hash = segments[0]!.initialDocumentHash;
    } catch {
      replayer = null;
    }
  }

  for (const segment of segments) {
    const index = sessionOf(sessions, segment);
    // The sessions of a summary are unions of its segments' spans, so every
    // segment is in one. Were one outside all, it is not replayed, the next
    // segment does not start where the replay stands, and every later session
    // carries only its span: never a guess.
    if (index < 0) continue;
    reached[index] = true;
    const fits =
      replayer !== null &&
      hash === segment.initialDocumentHash &&
      segment.captureContext.transactionFormat === replayer.transactionFormat &&
      inTime();
    if (!fits || replayer === null) {
      known[index] = false;
      replayer = null;
      continue;
    }
    let current = document;
    try {
      for (const event of segment.events) {
        replayed += 1;
        if (replayed % SESSION_WORDS_PAUSE_EVERY === 0) await pause();
        if (!inTime()) throw new Error("past the time bound");
        const parts = replayer.applyInParts?.(current, event);
        if (!parts) {
          current = replayer.apply(current, event);
          continue;
        }
        // The first part starts right after the check above.
        for (let index = 0; ; index += 1) {
          const part = parts.next();
          if (part.done) {
            current = part.value;
            break;
          }
          if (index === 0) continue;
          if (index % SESSION_WORDS_PAUSE_PARTS === 0) await pause();
          if (!inTime()) throw new Error("past the time bound");
        }
      }
      const { sha256 } = await digestCanonicalDocumentV2(replayer.toCanonical(current));
      if (sha256 !== segment.finalDocumentHash) throw new Error("final hash differs");
    } catch {
      known[index] = false;
      replayer = null;
      continue;
    }
    const change = wordChange(document, current);
    document = current;
    hash = segment.finalDocumentHash;
    added[index]! += change.added;
    deleted[index]! += change.deleted;
  }

  const items = sessions.map(({ from, to }, index) =>
    known[index] && reached[index]
      ? { from, to, wordsAdded: added[index]!, wordsDeleted: deleted[index]! }
      : { from, to },
  );
  return { items, cutByTime };
}

/** `tallySessionWords` without the flag. */
export async function countSessionWords(
  segments: readonly EvidenceSegment[],
  sessions: readonly SessionSpan[],
  budget: SessionWordsBudget = DEFAULT_BUDGET,
): Promise<SessionWords[]> {
  return (await tallySessionWords(segments, sessions, budget)).items;
}

export type SessionWordsCounterOptions = {
  /** Counts kept, the least recently used dropped first. */
  maxEntries: number;
  /** Counts that may run at once in this process. */
  maxConcurrent: number;
  tally?: (
    segments: readonly EvidenceSegment[],
    sessions: readonly SessionSpan[],
  ) => Promise<SessionWordsTally>;
};

export type SessionWordsCounter = {
  /**
   * The counts of one package. `head` names its chain: the hash of the last
   * stored segment, which binds the package and every segment before it. The
   * same head and sessions give the cached counts, also those the time bound
   * cut (kept marked as cut), so a repeated request never replays again; with
   * `maxConcurrent` counts already running, `undefined` (the field is left
   * out of the response).
   */
  count(
    head: string,
    segments: readonly EvidenceSegment[],
    sessions: readonly SessionSpan[],
  ): Promise<SessionWords[] | undefined>;
};

/** Limits the cost of counting: a bounded cache by chain head, and a bound on counts at once. */
export function createSessionWordsCounter(
  options: SessionWordsCounterOptions,
): SessionWordsCounter {
  const tally = options.tally ?? ((segments, sessions) => tallySessionWords(segments, sessions));
  const cache = new Map<string, SessionWordsTally>();
  let running = 0;
  return {
    async count(head, segments, sessions) {
      const key = JSON.stringify([head, sessions.map(({ from, to }) => [from, to])]);
      const cached = cache.get(key);
      if (cached) {
        // A Map keeps insertion order: moved to the end, it is the most recently used.
        cache.delete(key);
        cache.set(key, cached);
        return structuredClone(cached.items);
      }
      if (running >= options.maxConcurrent) return undefined;
      running += 1;
      try {
        const result = await tally(segments, sessions);
        // A cut count is kept too, marked as cut: replaying the same head again
        // would cost the whole bound again for the same evidence.
        cache.set(key, structuredClone(result));
        while (cache.size > options.maxEntries) cache.delete(cache.keys().next().value!);
        return result.items;
      } finally {
        running -= 1;
      }
    },
  };
}

/** The counter of the details route: one per process. */
export const SESSION_WORDS_COUNTER = createSessionWordsCounter({
  maxEntries: 512,
  maxConcurrent: 2,
});
