// SRV-0910 (Ductus#2052): the database port of the composition of a work by the
// kind of origin of its changes (20261213100300, app.work_origin_composition and
// the writers app.work_origin_record and app.work_origin_explain). One withActor
// transaction over one RPC, which decides whether the caller may read or write:
// the owner and the readers of the work read, only the owner writes; every
// refusal is one not_found (C-23). ZD401 is unauthenticated, ZD422 invalid,
// anything else unavailable. A row of an unexpected shape is unavailable too.
//
// SRV-KARTA-RASPON (Ductus#2055): the ranges of origin of a revision
// (20261218100000, app.work_origin_segments and the writer
// app.work_origin_segments_record, since PODRIJETLO-LEKTA-SRV
// app.work_origin_segments_record_lekta with the Lekta changes, since ORIG-UPIS
// app.work_origin_segments_record_text with the length of the text); ZD409 (or the key, when two race) is a
// conflict: the ranges of a revision are recorded once.
//
// NF-ORIG-SEDMA-VRSTA (Ductus#2071): the composition of the seven kinds
// (20261223380000, app.work_origin_composition_v2), unknown_input last; the
// six-kind composition counts unknown_input as pasted_unknown. A change may be
// recorded as unknown_input.
//
// ORIG-UPIS (attack plan Ductus#2106, OU-1a): the shares of one revision from its
// ranges (20261227850000, app.work_origin_shares). The ranges are recorded with
// the length of each block of the saved text, counted here from the text the
// server holds and never from the request; without that text the length stays
// unknown and the ranges are recorded as before.
//
// ED-POB-37: with `notes` a range may belong to a note (footnote) of a block
// (20261229140000). The text of the notes then counts as the text of the blocks
// does, and the shares say how their revision was counted. Without `notes` the
// statements and the answers of the ranges are those of before; a range of a
// note recorded earlier is then left out, never answered as one of the block.
import {
  blockTextsById,
  lektaChangesHold,
  noteTextsById,
  validateVersionedDocument,
} from "../../domain/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

export const ORIGIN_KINDS = [
  "typed",
  "assistant_inserted",
  "assistant_match",
  "imported_file",
  "pasted_known",
  "pasted_unknown",
] as const;
export type OriginKindName = (typeof ORIGIN_KINDS)[number];
/** The kinds of a range (ORIG-VRSTA-SRV): the six of the composition, then unknown_input. */
export const ORIGIN_SEGMENT_KINDS = [...ORIGIN_KINDS, "unknown_input"] as const;
export type OriginSegmentKindName = (typeof ORIGIN_SEGMENT_KINDS)[number];
/** The kinds of the second composition (NF-ORIG-SEDMA-VRSTA): the six, then unknown_input. */
export const ORIGIN_KINDS_WITH_UNKNOWN = ORIGIN_SEGMENT_KINDS;
export type OriginKindWithUnknownName = OriginSegmentKindName;
/** The kinds a change is recorded with: pasted_known only through the explanation. */
export type OriginRecordKind = Exclude<OriginKindWithUnknownName, "pasted_known">;

/** A share with the characters and the number of the recorded changes of its kind. */
export type OriginPart<Kind extends string = OriginKindName> = {
  readonly kind: Kind;
  readonly percent: number;
  readonly characters: number;
  readonly changes: number;
};
/** The basis of the shares: all the changes recorded in the work (NF-NAS-6-SRV). */
export type OriginBasis = { readonly characters: number; readonly changes: number };

type Failure = { readonly status: "unauthenticated" | "not_found" | "invalid" | "unavailable" };
export type OriginCompositionOutcome =
  | { readonly status: "ok"; readonly parts: readonly OriginPart[]; readonly basis: OriginBasis }
  | Failure;
export type OriginCompositionSecondOutcome =
  | {
      readonly status: "ok";
      readonly parts: readonly OriginPart<OriginKindWithUnknownName>[];
      readonly basis: OriginBasis;
    }
  | Failure;
export type OriginRecordOutcome = { readonly status: "ok"; readonly id: string } | Failure;
export type OriginExplainOutcome = { readonly status: "ok"; readonly explained: boolean } | Failure;

/** One range of origin of a revision (SRV-KARTA-RASPON, 20261218100000). */
export type OriginSegment = {
  readonly blockId: string;
  readonly start: number;
  readonly end: number;
  readonly kind: OriginSegmentKindName;
  readonly segmentRef: string | null;
  /** The place of the note among the notes of the block, from 0; absent for the block's own text. */
  readonly note?: number;
};
/** A range as the owner records it; changeId links it to its origin change. */
export type OriginSegmentInput = {
  readonly blockId: string;
  readonly start: number;
  readonly end: number;
  readonly kind: OriginSegmentKindName;
  readonly segmentRef?: string;
  readonly changeId?: string;
  /** The place of the note among the notes of the block, from 0 (ED-POB-37); start and end count in it. */
  readonly note?: number;
};
/**
 * A change Lekta made that stands in a revision (PODRIJETLO-LEKTA-SRV,
 * 20261224500000): the range of code points of the block where Lekta's text
 * stands (end at or above start) and the text Lekta replaced there, verbatim.
 * The Lab's withoutLekta (ductura/Lab shared/paste-sign.ts, LektaEdit) reads
 * exactly these four fields.
 */
export type LektaEdit = {
  readonly blockId: string;
  readonly start: number;
  readonly end: number;
  readonly before: string;
};
export type OriginSegmentsOutcome =
  | {
      readonly status: "ok";
      readonly revision: number | null;
      readonly segments: readonly OriginSegment[];
      /** The Lekta changes recorded with the ranges of `revision`; none without one. */
      readonly lektaEdits: readonly LektaEdit[];
    }
  | Failure;
/** How far the ranges cover the text of the revision shown (app.work_origin_shares). */
export const ORIGIN_SHARE_STATES = [
  "none",
  "shared_work",
  "mismatch",
  "older_revision",
  "unknown_length",
  "partial",
  "complete",
] as const;
export type OriginShareStateName = (typeof ORIGIN_SHARE_STATES)[number];
export type OriginShares = {
  readonly shownRevision: number;
  readonly revision: number | null;
  readonly state: OriginShareStateName;
  readonly basisCharacters: number;
  /** The length of the text of the revision shown; null while it is not known. */
  readonly textCharacters: number | null;
  /**
   * How the text of `revision` was counted: 1 the blocks alone, 2 their notes
   * too (ED-POB-37). Null while `revision` is; shares of 1 and 2 have a
   * different basis and are not compared.
   */
  readonly countVersion: 1 | 2 | null;
  readonly parts: readonly {
    readonly kind: OriginKindWithUnknownName;
    readonly percent: number;
    readonly characters: number;
  }[];
};
export type OriginSharesOutcome =
  { readonly status: "ok"; readonly shares: OriginShares } | Failure;
export type OriginSegmentsRecordOutcome =
  { readonly status: "ok"; readonly recorded: number } | { readonly status: "conflict" } | Failure;

export type OriginKind = {
  composition(token: string, documentId: string): Promise<OriginCompositionOutcome>;
  /** The seven kinds, unknown_input on its own (NF-ORIG-SEDMA-VRSTA). */
  compositionSecond(token: string, documentId: string): Promise<OriginCompositionSecondOutcome>;
  /** The student owner records a change; a paste is recorded as pasted_unknown. */
  record(
    token: string,
    documentId: string,
    kind: OriginRecordKind,
    characters: number,
    /** ARH-S9b: the key of one press of the button, in lower case; absent means a new request. */
    requestKey?: string,
  ): Promise<OriginRecordOutcome>;
  /** pasted_unknown becomes pasted_known; the original kind stays recorded. */
  explain(token: string, documentId: string, changeId: string): Promise<OriginExplainOutcome>;
  /**
   * The ranges of the latest recorded revision at or below `revision` (any
   * when null); the owner and the readers read the same.
   */
  segments(
    token: string,
    documentId: string,
    revision: number | null,
  ): Promise<OriginSegmentsOutcome>;
  /** The shares of the ranges for `revision`, for the submitted or the latest one when null. */
  shares(token: string, documentId: string, revision: number | null): Promise<OriginSharesOutcome>;
  /**
   * The student owner records the ranges of a saved revision and the Lekta
   * changes standing in it, once, in one call. The database checks the ranges
   * declared typed against the bound (ED-NEMOGUC-UNOS-SRV) and every change;
   * first each Lekta change is checked against the saved text of the revision
   * and of the one before (PODRIJETLO-LEKTA-PROVJERA-BEFORE-SRV), invalid when
   * it does not hold.
   */
  recordSegments(
    token: string,
    documentId: string,
    revision: number,
    segments: readonly OriginSegmentInput[],
    lektaEdits?: readonly LektaEdit[],
  ): Promise<OriginSegmentsRecordOutcome>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const BLOCK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SEGMENT_REF = /^[^\u0000-\u001f\u007f-\u009f]{1,128}$/u;

class Malformed extends Error {}
/** A Lekta change that does not hold against the saved text: 422, as the database's ZD422. */
class LektaMismatch extends Error {}

function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

function failureOf(thrown: unknown): Failure {
  if (thrown instanceof Malformed) return { status: "unavailable" };
  if (thrown instanceof LektaMismatch) return { status: "invalid" };
  const code = codeOf(thrown);
  if (code === "ZD401") return { status: "unauthenticated" };
  if (code === "ZD403") return { status: "not_found" };
  if (code === "ZD422") return { status: "invalid" };
  return { status: "unavailable" };
}

function toParts<Kind extends string>(
  rows: readonly Record<string, unknown>[],
  kinds: readonly Kind[],
): OriginPart<Kind>[] {
  if (rows.length !== kinds.length) throw new Malformed();
  return rows.map((row, index) => {
    const percent = typeof row.percent === "string" ? Number(row.percent) : row.percent;
    const characters = wholeOf(row.characters);
    const changes = wholeOf(row.changes);
    if (
      row.kind !== kinds[index] ||
      typeof percent !== "number" ||
      !Number.isFinite(percent) ||
      percent < 0 ||
      percent > 100 ||
      characters === null ||
      changes === null ||
      (characters === 0) !== (changes === 0)
    ) {
      throw new Malformed();
    }
    return { kind: kinds[index]!, percent, characters, changes };
  });
}

/** The sum over all kinds; past 2^53-1 the answer cannot be stated exactly. */
function basisOf(parts: readonly OriginPart<string>[]): OriginBasis {
  const characters = parts.reduce((sum, part) => sum + part.characters, 0);
  const changes = parts.reduce((sum, part) => sum + part.changes, 0);
  if (!Number.isSafeInteger(characters) || !Number.isSafeInteger(changes)) throw new Malformed();
  return { characters, changes };
}

/** A whole number from a bigint column (pg sends it as a string). */
function wholeOf(value: unknown): number | null {
  const number =
    typeof value === "string" && /^(?:0|[1-9][0-9]{0,15})$/.test(value) ? Number(value) : value;
  return typeof number === "number" && Number.isSafeInteger(number) && number >= 0 ? number : null;
}

function toSegments(rows: readonly Record<string, unknown>[]): {
  revision: number | null;
  segments: OriginSegment[];
} {
  if (rows.length === 0) return { revision: null, segments: [] };
  const revision = wholeOf(rows[0]!.revision);
  if (revision === null) throw new Malformed();
  const segments = rows.map((row) => {
    const start = row.start;
    const end = row.end;
    const kind = ORIGIN_SEGMENT_KINDS.find((candidate) => candidate === row.kind);
    const ref = row.segmentRef;
    const note = row.note ?? null;
    if (
      (note !== null && (wholeOf(note) === null || typeof note !== "number")) ||
      wholeOf(row.revision) !== revision ||
      typeof row.blockId !== "string" ||
      !BLOCK_ID.test(row.blockId) ||
      typeof start !== "number" ||
      typeof end !== "number" ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end <= start ||
      end > 10_000_000 ||
      kind === undefined ||
      (ref !== null && (typeof ref !== "string" || !SEGMENT_REF.test(ref)))
    ) {
      throw new Malformed();
    }
    const range = { blockId: row.blockId, start, end, kind, segmentRef: ref };
    return note === null ? range : { ...range, note: note as number };
  });
  return { revision, segments };
}

/** States that give no share: every number is 0 and means that there is no data. */
const WITHOUT_SHARES: readonly OriginShareStateName[] = ["none", "shared_work", "mismatch"];

function toShares(rows: readonly Record<string, unknown>[]): OriginShares {
  const first = rows[0];
  const state = ORIGIN_SHARE_STATES.find((candidate) => candidate === first?.state);
  const shownRevision = wholeOf(first?.shownRevision);
  const revision = first?.revision === null ? null : wholeOf(first?.revision);
  const basisCharacters = wholeOf(first?.basisCharacters);
  const textCharacters = first?.textCharacters === null ? null : wholeOf(first?.textCharacters);
  const count = first?.countVersion;
  const countVersion = count === 1 || count === 2 ? count : null;
  if (
    rows.length !== ORIGIN_KINDS_WITH_UNKNOWN.length ||
    (countVersion === null && count !== null) ||
    (countVersion === null) !== (revision === null) ||
    state === undefined ||
    shownRevision === null ||
    basisCharacters === null ||
    (textCharacters === null && first?.textCharacters !== null) ||
    (revision === null) !== (state === "none" || state === "shared_work") ||
    (revision !== null && revision > shownRevision)
  ) {
    throw new Malformed();
  }
  const parts = rows.map((row, index) => {
    const kind = ORIGIN_KINDS_WITH_UNKNOWN[index]!;
    const percent = typeof row.percent === "string" ? Number(row.percent) : row.percent;
    const characters = wholeOf(row.characters);
    if (row.kind !== kind || typeof percent !== "number" || !(percent >= 0 && percent <= 100)) {
      throw new Malformed();
    }
    if (characters === null) throw new Malformed();
    return { kind, percent, characters };
  });
  const recorded = parts.reduce((sum, part) => sum + part.characters, 0);
  // The numbers must say what the state says, or nothing is answered.
  const holds = WITHOUT_SHARES.includes(state)
    ? recorded === 0 && basisCharacters === 0
    : state === "partial"
      ? recorded > 0 && recorded < basisCharacters && textCharacters === basisCharacters
      : recorded > 0 &&
        recorded === basisCharacters &&
        textCharacters === (state === "complete" ? basisCharacters : null);
  if (!holds) throw new Malformed();
  return { shownRevision, revision, state, basisCharacters, textCharacters, countVersion, parts };
}

/** The longest replaced text the database keeps, in code points. */
const LEKTA_BEFORE_MAX = 2000;

function toLektaEdits(rows: readonly Record<string, unknown>[]): LektaEdit[] {
  return rows.map((row) => {
    const { blockId, start, end, before } = row;
    if (
      typeof blockId !== "string" ||
      !BLOCK_ID.test(blockId) ||
      typeof start !== "number" ||
      typeof end !== "number" ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end < start ||
      end > 10_000_000 ||
      typeof before !== "string" ||
      (end === start && before === "") ||
      [...before].length > LEKTA_BEFORE_MAX ||
      /(?![\n\t])[\p{Cc}\p{Cs}]/u.test(before)
    ) {
      throw new Malformed();
    }
    return { blockId, start, end, before };
  });
}

/** The document of a saved body; null when the body is no text document. */
function documentOfBody(body: unknown) {
  if (typeof body !== "string") throw new Malformed();
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  const outcome = validateVersionedDocument(parsed);
  return outcome.ok ? outcome.doc : null;
}

/** The text blocks of a saved body by node id; null when the body is no text document. */
function blocksOfBody(body: unknown): Map<string, string> | null {
  const document = documentOfBody(body);
  return document === null ? null : blockTextsById(document);
}

/** The length of a text in code points, the unit of the ranges. */
const lengthOf = (text: string): number => Array.from(text).length;

/**
 * The length of each block of the saved text of a revision in code points, the
 * unit of the ranges, and of each note of each block that has any; null when
 * the server holds no such text. Only the revision itself leaves the database,
 * not the one before it.
 */
async function textLengths(
  tx: ActorTransaction,
  documentId: string,
  revision: number,
): Promise<{ blocks: Record<string, number>; notes: Record<string, number[]> } | null> {
  const { rows } = await tx.query<Record<string, unknown>>(
    "SELECT body FROM app.work_lekta_revision_texts($1, $2::bigint) WHERE revision = $2::bigint",
    [documentId, String(revision)],
  );
  const document = rows.length === 1 ? documentOfBody(rows[0]!.body) : null;
  if (document === null) return null;
  return {
    blocks: Object.fromEntries(
      [...blockTextsById(document)].map(([id, text]) => [id.toLowerCase(), lengthOf(text)]),
    ),
    notes: Object.fromEntries(
      [...noteTextsById(document)].map(([id, texts]) => [id.toLowerCase(), texts.map(lengthOf)]),
    ),
  };
}

/**
 * PODRIJETLO-LEKTA-PROVJERA-BEFORE-SRV: the Lekta changes checked against the
 * saved text, in the transaction of the record and before it. The read of the
 * text of the revision and of the one before (app.work_lekta_revision_texts:
 * the owner and a present member of the team of a shared document, ZD403 for
 * anyone else) and the changes recorded with the one before; a change that
 * does not hold is LektaMismatch.
 */
async function checkLektaEdits(
  tx: ActorTransaction,
  documentId: string,
  revision: number,
  lektaEdits: readonly LektaEdit[],
): Promise<void> {
  const rows = (
    await tx.query<Record<string, unknown>>(
      "SELECT revision, body FROM app.work_lekta_revision_texts($1, $2::bigint)",
      [documentId, String(revision)],
    )
  ).rows;
  let current: Map<string, string> | null = null;
  let previous: Map<string, string> | null = null;
  for (const row of rows) {
    const at = wholeOf(row.revision);
    if (at === revision && current === null) current = blocksOfBody(row.body);
    else if (at === revision - 1 && previous === null) previous = blocksOfBody(row.body);
    else throw new Malformed();
  }
  // No text of the revision: nothing can stand in it.
  if (current === null) throw new LektaMismatch();
  const previousChanges =
    previous === null
      ? []
      : toLektaEdits(
          (
            await tx.query<Record<string, unknown>>(
              'SELECT block_id AS "blockId", start_at AS "start", end_at AS "end", before_text AS "before" FROM app.work_lekta_edits($1, $2::bigint)',
              [documentId, String(revision - 1)],
            )
          ).rows,
        );
  if (!lektaChangesHold(lektaEdits, { current, previous, previousChanges })) {
    throw new LektaMismatch();
  }
}

/**
 * Only the owner records, so only the owner is told that a change does not
 * hold; anyone else who reads the text gets the answer of the record itself.
 */
async function ownsWork(tx: ActorTransaction, documentId: string): Promise<boolean> {
  const { rows } = await tx.query(
    `SELECT 1 FROM evidence.document d JOIN app.current_actor() a
         ON a.user_id = d.principal_id AND a.institution_id = d.institution_id
      WHERE d.id = $1`,
    [documentId],
  );
  return rows.length === 1;
}

/** The bound of typed ranges (server/settings/origin-typed-bound.ts); null when the check is off. */
export type TypedBound = { readonly perSecond: number; readonly reserve: number } | null;

/** `notes`: whether ranges of notes are recorded and answered (server/settings/origin-segment-notes.ts). */
export function createOriginKind(
  withActor: WithActor,
  typedBound: TypedBound = null,
  notes = false,
): OriginKind {
  return {
    async composition(token, documentId) {
      try {
        return await withWork(
          withActor,
          token,
          documentId,
          async (tx, { id }): Promise<OriginCompositionOutcome> => {
            const rows = (
              await tx.query<Record<string, unknown>>(
                "SELECT kind, percent, characters, changes FROM app.work_origin_composition($1)",
                [id],
              )
            ).rows;
            const parts = toParts(rows, ORIGIN_KINDS);
            return { status: "ok", parts, basis: basisOf(parts) };
          },
        );
      } catch (thrown) {
        return failureOf(thrown);
      }
    },
    async compositionSecond(token, documentId) {
      try {
        return await withWork(
          withActor,
          token,
          documentId,
          async (tx, { id }): Promise<OriginCompositionSecondOutcome> => {
            const rows = (
              await tx.query<Record<string, unknown>>(
                "SELECT kind, percent, characters, changes FROM app.work_origin_composition_v2($1)",
                [id],
              )
            ).rows;
            const parts = toParts(rows, ORIGIN_KINDS_WITH_UNKNOWN);
            return { status: "ok", parts, basis: basisOf(parts) };
          },
        );
      } catch (thrown) {
        return failureOf(thrown);
      }
    },
    async record(token, documentId, kind, characters, requestKey) {
      try {
        return await withWork(
          withActor,
          token,
          documentId,
          async (tx, work): Promise<OriginRecordOutcome> => {
            const rows = (
              requestKey === undefined
                ? await tx.query<Record<string, unknown>>(
                    "SELECT app.work_origin_record($1, $2, $3)::text AS id",
                    [work.id, kind, characters],
                  )
                : await tx.query<Record<string, unknown>>(
                    "SELECT app.work_origin_record_with_key($1, $2::uuid, $3, $4)::text AS id",
                    [work.id, requestKey, kind, characters],
                  )
            ).rows;
            const id = rows[0]?.id;
            if (rows.length !== 1 || typeof id !== "string" || !UUID.test(id))
              throw new Malformed();
            return { status: "ok", id };
          },
        );
      } catch (thrown) {
        // ZD409 is only the request key with other content; the route declares no 409.
        if (codeOf(thrown) === "ZD409") return { status: "invalid" };
        return failureOf(thrown);
      }
    },
    async explain(token, documentId, changeId) {
      try {
        return await withWork(
          withActor,
          token,
          documentId,
          async (tx, { id }): Promise<OriginExplainOutcome> => {
            const rows = (
              await tx.query<Record<string, unknown>>(
                "SELECT app.work_origin_explain($1, $2::uuid) AS explained",
                [id, changeId],
              )
            ).rows;
            const explained = rows[0]?.explained;
            if (rows.length !== 1 || typeof explained !== "boolean") throw new Malformed();
            return { status: "ok", explained };
          },
        );
      } catch (thrown) {
        return failureOf(thrown);
      }
    },
    async segments(token, documentId, revision) {
      try {
        return await withWork(
          withActor,
          token,
          documentId,
          async (tx, { id }): Promise<OriginSegmentsOutcome> => {
            const rows = (
              await tx.query<Record<string, unknown>>(
                notes
                  ? 'SELECT revision, block_id AS "blockId", start_at AS "start", end_at AS "end", kind, segment_ref AS "segmentRef", note FROM app.work_origin_segments_notes($1, $2::bigint)'
                  : 'SELECT revision, block_id AS "blockId", start_at AS "start", end_at AS "end", kind, segment_ref AS "segmentRef" FROM app.work_origin_segments($1, $2::bigint)',
                [id, revision === null ? null : String(revision)],
              )
            ).rows;
            const { revision: answered, segments } = toSegments(rows);
            // PODRIJETLO-LEKTA-SRV: the Lekta changes of exactly the revision answered.
            const lektaEdits =
              answered === null
                ? []
                : toLektaEdits(
                    (
                      await tx.query<Record<string, unknown>>(
                        'SELECT block_id AS "blockId", start_at AS "start", end_at AS "end", before_text AS "before" FROM app.work_lekta_edits($1, $2::bigint)',
                        [id, String(answered)],
                      )
                    ).rows,
                  );
            return { status: "ok", revision: answered, segments, lektaEdits };
          },
        );
      } catch (thrown) {
        return failureOf(thrown);
      }
    },
    async shares(token, documentId, revision) {
      try {
        return await withWork(
          withActor,
          token,
          documentId,
          async (tx, { id }): Promise<OriginSharesOutcome> => {
            const rows = (
              await tx.query<Record<string, unknown>>(
                'SELECT kind, percent, characters, shown_revision AS "shownRevision", revision, state, basis_characters AS "basisCharacters", text_characters AS "textCharacters", count_version AS "countVersion" FROM app.work_origin_shares_counted($1, $2::bigint)',
                [id, revision === null ? null : String(revision)],
              )
            ).rows;
            return { status: "ok", shares: toShares(rows) };
          },
        );
      } catch (thrown) {
        return failureOf(thrown);
      }
    },
    async recordSegments(token, documentId, revision, segments, lektaEdits = []) {
      try {
        return await withWork(
          withActor,
          token,
          documentId,
          async (tx, { id }): Promise<OriginSegmentsRecordOutcome> => {
            if (lektaEdits.length > 0) {
              try {
                await checkLektaEdits(tx, id, revision, lektaEdits);
              } catch (thrown) {
                if (thrown instanceof LektaMismatch && !(await ownsWork(tx, id))) {
                  return { status: "not_found" };
                }
                throw thrown;
              }
            }
            const lengths = await textLengths(tx, id, revision);
            const rows = (
              await tx.query<Record<string, unknown>>(
                notes
                  ? "SELECT app.work_origin_segments_record_notes($1, $2::bigint, $3::jsonb, $4::integer, $5::integer, $6::jsonb, $7::jsonb, $8::jsonb) AS recorded"
                  : "SELECT app.work_origin_segments_record_text($1, $2::bigint, $3::jsonb, $4::integer, $5::integer, $6::jsonb, $7::jsonb) AS recorded",
                [
                  id,
                  String(revision),
                  JSON.stringify(segments),
                  typedBound?.perSecond ?? null,
                  typedBound?.reserve ?? null,
                  JSON.stringify(lektaEdits),
                  lengths === null ? null : JSON.stringify(lengths.blocks),
                  ...(notes ? [lengths === null ? null : JSON.stringify(lengths.notes)] : []),
                ],
              )
            ).rows;
            const recorded = rows[0]?.recorded;
            if (rows.length !== 1 || typeof recorded !== "number") throw new Malformed();
            return { status: "ok", recorded };
          },
        );
      } catch (thrown) {
        const code = codeOf(thrown);
        // A second snapshot of the same revision, also when two race (the key).
        if (code === "ZD409" || code === "23505") return { status: "conflict" };
        return failureOf(thrown);
      }
    },
  };
}
