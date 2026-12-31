// ED-NOV-05-SRV: where a student's work repeats their own earlier submitted
// work. Both texts are replayed from their records with every check of the
// comparison of versions (server/evidence/compare), one after the other so
// that one request holds one record at a time, and then matched. The answer
// holds places only; no share and no grade is computed anywhere on the way.
// The caller has already read both records under the session's rights.
import type { OwnReuseRecord } from "../../database/index.ts";
import { findOwnReuse, type OwnReuseSpan } from "../../domain/index.ts";
import {
  blockIdsOf,
  blocksOf,
  type CompareDeps,
  type CompareUnavailableReason,
  MAX_COMPARE_BLOCKS,
  readRecordTexts,
} from "../compare/index.ts";

export type OwnReuseDeps<TV1, TV3, TV2, TV4, TV5> = Pick<
  CompareDeps<TV1, TV3, TV2, TV4, TV5>,
  "payloads" | "replayers"
>;

/** `blockId` is the id of the node the block is; missing when the node has none that can be read. */
type ShownSpan = OwnReuseSpan & { readonly blockId?: string };
export type ShownReusePlace = {
  readonly current: ShownSpan;
  readonly earlier: ShownSpan;
  /** The words as the current work has them. */
  readonly text: string;
};

export type OwnReuseAnswer =
  | { readonly status: "ok"; readonly places: ShownReusePlace[]; readonly more: boolean }
  | { readonly status: "too_large" | "not_text" }
  /** The reason is a closed code for the server's own record, never for the answer. */
  | { readonly status: "unavailable"; readonly reason: CompareUnavailableReason };

type Text = { status: "ok"; blocks: string[]; ids: (string | null)[] };

/** The blocks of the last revision of a record; a record with no segment has none. */
async function textOf<TV1, TV3, TV2, TV4, TV5>(
  deps: OwnReuseDeps<TV1, TV3, TV2, TV4, TV5>,
  record: OwnReuseRecord,
): Promise<Text | Exclude<OwnReuseAnswer, { status: "ok" }>> {
  const last = record.segmentHashes.length;
  if (last === 0) return { status: "ok", blocks: [], ids: [] };
  const read = await readRecordTexts(deps, record, last, last);
  if (read.status === "unavailable") return read;
  if (read.status === "too_large") return { status: "too_large" };
  // The one refusal of a listed record: its steps are of slides or a spreadsheet.
  if (read.status !== "ok") return { status: "not_text" };
  const blocks = blocksOf(read.to);
  const ids = blockIdsOf(read.to);
  if (blocks === null || ids === null) {
    return { status: "unavailable", reason: "document_unreadable" };
  }
  if (blocks.length > MAX_COMPARE_BLOCKS) return { status: "too_large" };
  return { status: "ok", blocks: blocks.map(({ text }) => text), ids };
}

/** The places where the last revision of `current` repeats the last revision of `earlier`. */
export async function readOwnReuse<TV1, TV3, TV2, TV4, TV5>(
  deps: OwnReuseDeps<TV1, TV3, TV2, TV4, TV5>,
  current: OwnReuseRecord,
  earlier: OwnReuseRecord,
): Promise<OwnReuseAnswer> {
  const now = await textOf(deps, current);
  if (now.status !== "ok") return now;
  const before = await textOf(deps, earlier);
  if (before.status !== "ok") return before;
  const found = findOwnReuse(now.blocks, before.blocks);
  if (found.status !== "ok") return found;
  const shown = (span: OwnReuseSpan, ids: Text["ids"]): ShownSpan => {
    const blockId = ids[span.block] ?? null;
    return blockId === null ? span : { ...span, blockId };
  };
  return {
    status: "ok",
    more: found.more,
    places: found.places.map((place) => ({
      current: shown(place.current, now.ids),
      earlier: shown(place.earlier, before.ids),
      text: now.blocks[place.current.block]!.slice(place.current.start, place.current.end),
    })),
  };
}
