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
// app.work_origin_segments_record_lekta with the Lekta changes); ZD409 (or the key, when two race) is a
// conflict: the ranges of a revision are recorded once.
//
// NF-ORIG-SEDMA-VRSTA (Ductus#2071): the composition of the seven kinds
// (20261223380000, app.work_origin_composition_v2), unknown_input last; the
// six-kind composition counts unknown_input as pasted_unknown. A change may be
// recorded as unknown_input.
import type { WithActor } from "../index.ts";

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
};
/** A range as the owner records it; changeId links it to its origin change. */
export type OriginSegmentInput = {
  readonly blockId: string;
  readonly start: number;
  readonly end: number;
  readonly kind: OriginSegmentKindName;
  readonly segmentRef?: string;
  readonly changeId?: string;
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
  /**
   * The student owner records the ranges of a saved revision and the Lekta
   * changes standing in it, once, in one call. The database checks the ranges
   * declared typed against the bound (ED-NEMOGUC-UNOS-SRV) and every change.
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

function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

function failureOf(thrown: unknown): Failure {
  if (thrown instanceof Malformed) return { status: "unavailable" };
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
    if (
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
    return { blockId: row.blockId, start, end, kind, segmentRef: ref };
  });
  return { revision, segments };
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

/** The bound of typed ranges (server/settings/origin-typed-bound.ts); null when the check is off. */
export type TypedBound = { readonly perSecond: number; readonly reserve: number } | null;

export function createOriginKind(withActor: WithActor, typedBound: TypedBound = null): OriginKind {
  return {
    async composition(token, documentId) {
      try {
        return await withActor(token, async (tx): Promise<OriginCompositionOutcome> => {
          const rows = (
            await tx.query<Record<string, unknown>>(
              "SELECT kind, percent, characters, changes FROM app.work_origin_composition($1)",
              [documentId],
            )
          ).rows;
          const parts = toParts(rows, ORIGIN_KINDS);
          return { status: "ok", parts, basis: basisOf(parts) };
        });
      } catch (thrown) {
        return failureOf(thrown);
      }
    },
    async compositionSecond(token, documentId) {
      try {
        return await withActor(token, async (tx): Promise<OriginCompositionSecondOutcome> => {
          const rows = (
            await tx.query<Record<string, unknown>>(
              "SELECT kind, percent, characters, changes FROM app.work_origin_composition_v2($1)",
              [documentId],
            )
          ).rows;
          const parts = toParts(rows, ORIGIN_KINDS_WITH_UNKNOWN);
          return { status: "ok", parts, basis: basisOf(parts) };
        });
      } catch (thrown) {
        return failureOf(thrown);
      }
    },
    async record(token, documentId, kind, characters) {
      try {
        return await withActor(token, async (tx): Promise<OriginRecordOutcome> => {
          const rows = (
            await tx.query<Record<string, unknown>>(
              "SELECT app.work_origin_record($1, $2, $3)::text AS id",
              [documentId, kind, characters],
            )
          ).rows;
          const id = rows[0]?.id;
          if (rows.length !== 1 || typeof id !== "string" || !UUID.test(id)) throw new Malformed();
          return { status: "ok", id };
        });
      } catch (thrown) {
        return failureOf(thrown);
      }
    },
    async explain(token, documentId, changeId) {
      try {
        return await withActor(token, async (tx): Promise<OriginExplainOutcome> => {
          const rows = (
            await tx.query<Record<string, unknown>>(
              "SELECT app.work_origin_explain($1, $2::uuid) AS explained",
              [documentId, changeId],
            )
          ).rows;
          const explained = rows[0]?.explained;
          if (rows.length !== 1 || typeof explained !== "boolean") throw new Malformed();
          return { status: "ok", explained };
        });
      } catch (thrown) {
        return failureOf(thrown);
      }
    },
    async segments(token, documentId, revision) {
      try {
        return await withActor(token, async (tx): Promise<OriginSegmentsOutcome> => {
          const rows = (
            await tx.query<Record<string, unknown>>(
              'SELECT revision, block_id AS "blockId", start_at AS "start", end_at AS "end", kind, segment_ref AS "segmentRef" FROM app.work_origin_segments($1, $2::bigint)',
              [documentId, revision === null ? null : String(revision)],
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
                      [documentId, String(answered)],
                    )
                  ).rows,
                );
          return { status: "ok", revision: answered, segments, lektaEdits };
        });
      } catch (thrown) {
        return failureOf(thrown);
      }
    },
    async recordSegments(token, documentId, revision, segments, lektaEdits = []) {
      try {
        return await withActor(token, async (tx): Promise<OriginSegmentsRecordOutcome> => {
          const rows = (
            await tx.query<Record<string, unknown>>(
              "SELECT app.work_origin_segments_record_lekta($1, $2::bigint, $3::jsonb, $4::integer, $5::integer, $6::jsonb) AS recorded",
              [
                documentId,
                String(revision),
                JSON.stringify(segments),
                typedBound?.perSecond ?? null,
                typedBound?.reserve ?? null,
                JSON.stringify(lektaEdits),
              ],
            )
          ).rows;
          const recorded = rows[0]?.recorded;
          if (rows.length !== 1 || typeof recorded !== "number") throw new Malformed();
          return { status: "ok", recorded };
        });
      } catch (thrown) {
        const code = codeOf(thrown);
        // A second snapshot of the same revision, also when two race (the key).
        if (code === "ZD409" || code === "23505") return { status: "conflict" };
        return failureOf(thrown);
      }
    },
  };
}
