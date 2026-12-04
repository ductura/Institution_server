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
} from "../../domain/index.ts";
import {
  createEditStepsV1OnV2Replayer,
  createEditStepsV1Replayer,
  createEditStepsV3Replayer,
  createEditStepsV4Replayer,
} from "../../external/storage/index.ts";

/**
 * PRIKAZ-RADA-SRV-RIJECI-SESIJE (D-317; Ductus#2063 c.7426646977): the words
 * added and deleted in each session of a text work, raw counts only. Rates,
 * shares and pauses are derived by the client, never here.
 *
 * A word is a run of letters, marks and digits; an apostrophe or a hyphen
 * between two such runs keeps them one word ("tzv.-ne" is two, "e-pošta" one).
 *
 * Counted per recorded change (event): the document is replayed from revision
 * 0 with the same step replayers as the reconstruction at submission, and
 * after every event the words of the top-level blocks it changed are compared
 * with the words of those blocks before it, as multisets. A word that is new
 * counts as added, one that is gone as deleted; editing a word inside counts
 * one of each, and a word moved between the changed blocks counts as neither.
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

/** How long one count may replay, and the clock it reads (tests pass their own). */
export type SessionWordsBudget = { limitMs: number; now: () => number };

/** The replay of a details request is bounded; past it counts are left out, never 503. */
export const SESSION_WORDS_BUDGET_MS = 5_000;

const DEFAULT_BUDGET: SessionWordsBudget = {
  limitMs: SESSION_WORDS_BUDGET_MS,
  now: () => performance.now(),
};

const WORD = /[\p{L}\p{M}\p{N}]+(?:['’-][\p{L}\p{M}\p{N}]+)*/gu;

/** The words of a text, in order. */
export function wordsOf(text: string): string[] {
  return text.match(WORD) ?? [];
}

/** The ProseMirror node every text replayer's document is or holds. */
type BlockNode = {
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
 * The text of a node. A table of document v4 is a leaf that keeps its cells in
 * `attrs.rows`, so its words are read from there; any other leaf is a space.
 */
function textOf(node: BlockNode): string {
  const rows = node.attrs?.["rows"];
  if (Array.isArray(rows)) {
    return rows
      .flat()
      .filter((cell): cell is string => typeof cell === "string")
      .join(" ");
  }
  return node.textBetween(0, node.content.size, " ", textOf);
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
] as [string, Start][]);

/** The session that holds a segment: sessions are unions of segment spans. */
function sessionOf(sessions: readonly SessionSpan[], segment: EvidenceSegment): number {
  const start = Date.parse(segment.observedStartedAt);
  const end = Date.parse(segment.observedEndedAt);
  return sessions.findIndex(
    (session) => Date.parse(session.from) <= start && end <= Date.parse(session.to),
  );
}

/**
 * Words added and deleted per session, in the order of `sessions`, from the
 * verified segments of one package in chain order. Sessions not counted carry
 * only their span.
 */
export async function countSessionWords(
  segments: readonly EvidenceSegment[],
  sessions: readonly SessionSpan[],
  budget: SessionWordsBudget = DEFAULT_BUDGET,
): Promise<SessionWords[]> {
  const added = sessions.map(() => 0);
  const deleted = sessions.map(() => 0);
  const known = sessions.map(() => true);
  const reached = sessions.map(() => false);

  const startedAt = budget.now();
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
    if (index < 0) continue;
    reached[index] = true;
    const fits =
      replayer !== null &&
      hash === segment.initialDocumentHash &&
      segment.captureContext.transactionFormat === replayer.transactionFormat &&
      budget.now() - startedAt <= budget.limitMs;
    if (!fits || replayer === null) {
      known[index] = false;
      replayer = null;
      continue;
    }
    let current = document;
    let segmentAdded = 0;
    let segmentDeleted = 0;
    try {
      for (const event of segment.events) {
        const next = replayer.apply(current, event);
        const change = wordChange(current, next);
        segmentAdded += change.added;
        segmentDeleted += change.deleted;
        current = next;
      }
      const { sha256 } = await digestCanonicalDocumentV2(replayer.toCanonical(current));
      if (sha256 !== segment.finalDocumentHash) throw new Error("final hash differs");
    } catch {
      known[index] = false;
      replayer = null;
      continue;
    }
    document = current;
    hash = segment.finalDocumentHash;
    added[index]! += segmentAdded;
    deleted[index]! += segmentDeleted;
  }

  return sessions.map(({ from, to }, index) =>
    known[index] && reached[index]
      ? { from, to, wordsAdded: added[index]!, wordsDeleted: deleted[index]! }
      : { from, to },
  );
}
