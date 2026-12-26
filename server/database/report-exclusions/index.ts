// IZVJ-UKLONI-IZVOR-SRV (Ductus#2074; Daniel 18 Dec 2026, c.7826641994 point 3):
// the database port of a teacher's exclusions of items of a work's report
// (20261226110000). A reader of the work excludes an item (a range of origin
// or a finding of the match with the assistant) with a required reason and
// restores it, again with a reason; the owner and the readers read the same
// record. Each write and its read of the result run in one withActor
// transaction, so the answer is the row just written. Every refusal is one
// not_found (C-23); ZD401 is unauthenticated, ZD422 invalid, ZD409 conflict,
// anything else unavailable; a row of an unexpected shape is unavailable too.
import type { ActorTransaction, WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

type Failure = {
  readonly status: "unauthenticated" | "not_found" | "invalid" | "conflict" | "unavailable";
};

export type ReportExclusionReason =
  "assignment_template" | "own_earlier_work" | "quotation" | "other";
export type ReportExclusionRole = "teacher" | "mentor" | "seminar_teacher";
export type ReportExclusionTarget =
  | {
      readonly kind: "origin_segment";
      readonly revision: number;
      readonly blockId: string;
      readonly start: number;
      readonly end: number;
    }
  | { readonly kind: "assistant_match"; readonly segmentRef: string; readonly messageId: string };
export type ReportExclusionActor = {
  readonly name: string | null;
  readonly role: ReportExclusionRole;
};
export type ReportExclusionRecord = {
  readonly exclusionId: string;
  readonly target: ReportExclusionTarget;
  readonly reason: ReportExclusionReason;
  readonly text: string;
  readonly excludedBy: ReportExclusionActor;
  readonly excludedAt: string;
  readonly restoration: {
    readonly text: string;
    readonly restoredBy: ReportExclusionActor;
    readonly restoredAt: string;
  } | null;
};
export type ReportExclusionInput = {
  readonly target: ReportExclusionTarget;
  readonly reason: ReportExclusionReason;
  readonly text: string;
};

export type ReportExclusionListOutcome =
  { readonly status: "ok"; readonly exclusions: readonly ReportExclusionRecord[] } | Failure;
export type ReportExclusionWriteOutcome =
  { readonly status: "ok"; readonly exclusion: ReportExclusionRecord } | Failure;

export type ReportExclusions = {
  /** The exclusions of a work with their restorations: the same for the owner and the readers. */
  list(token: string, documentId: string): Promise<ReportExclusionListOutcome>;
  /** A reader of the work excludes one item of its report. */
  exclude(
    token: string,
    documentId: string,
    input: ReportExclusionInput,
  ): Promise<ReportExclusionWriteOutcome>;
  /** A reader of the work restores an excluded item. */
  restore(
    token: string,
    documentId: string,
    exclusionId: string,
    text: string,
  ): Promise<ReportExclusionWriteOutcome>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REASONS: ReadonlySet<string> = new Set([
  "assignment_template",
  "own_earlier_work",
  "quotation",
  "other",
]);
const ROLES: ReadonlySet<string> = new Set(["teacher", "mentor", "seminar_teacher"]);

/** A row of an unexpected shape; the answer is unavailable. */
export class Malformed extends Error {}

function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

export function exclusionFailureOf(thrown: unknown): Failure {
  if (thrown instanceof Malformed) return { status: "unavailable" };
  const code = codeOf(thrown);
  if (code === "ZD401") return { status: "unauthenticated" };
  if (code === "ZD403") return { status: "not_found" };
  if (code === "ZD422") return { status: "invalid" };
  if (code === "ZD409") return { status: "conflict" };
  return { status: "unavailable" };
}

function uuid(value: unknown): string {
  if (typeof value !== "string" || !UUID.test(value)) throw new Malformed();
  return value;
}

function text(value: unknown): string {
  if (typeof value !== "string" || value === "") throw new Malformed();
  return value;
}

function whole(value: unknown): number {
  const number =
    typeof value === "string" && /^(0|[1-9][0-9]{0,15})$/.test(value) ? Number(value) : value;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 0) {
    throw new Malformed();
  }
  return number;
}

function instant(value: unknown): string {
  const date = value instanceof Date ? value : typeof value === "string" ? new Date(value) : null;
  if (date === null || Number.isNaN(date.getTime())) throw new Malformed();
  return date.toISOString();
}

function actor(name: unknown, role: unknown): ReportExclusionActor {
  if (typeof role !== "string" || !ROLES.has(role)) throw new Malformed();
  if (name !== null && (typeof name !== "string" || name === "")) throw new Malformed();
  return { name, role: role as ReportExclusionRole };
}

function targetOf(row: Record<string, unknown>): ReportExclusionTarget {
  if (row.target === "origin_segment") {
    const start = whole(row.startAt);
    const end = whole(row.endAt);
    if (end <= start || typeof row.blockId !== "string") throw new Malformed();
    return {
      kind: "origin_segment",
      revision: whole(row.revision),
      blockId: row.blockId,
      start,
      end,
    };
  }
  if (row.target === "assistant_match") {
    return {
      kind: "assistant_match",
      segmentRef: text(row.segmentRef),
      messageId: uuid(row.messageId),
    };
  }
  throw new Malformed();
}

/** What every exclusion records, whatever its item is; the columns are those of LIST_SQL. */
export function exclusionRecordOf<T extends object>(
  row: Record<string, unknown>,
  item: T,
): T & Omit<ReportExclusionRecord, "target"> {
  if (typeof row.reason !== "string" || !REASONS.has(row.reason)) throw new Malformed();
  const restored = row.restoredAt !== null && row.restoredAt !== undefined;
  return {
    exclusionId: uuid(row.id),
    ...item,
    reason: row.reason as ReportExclusionReason,
    text: text(row.reasonText),
    excludedBy: actor(row.excludedByName, row.excludedByRole),
    excludedAt: instant(row.excludedAt),
    restoration: restored
      ? {
          text: text(row.restoreText),
          restoredBy: actor(row.restoredByName, row.restoredByRole),
          restoredAt: instant(row.restoredAt),
        }
      : null,
  };
}

const LIST_SQL =
  'SELECT id, target, revision::text AS revision, block_id AS "blockId", start_at AS "startAt", end_at AS "endAt", segment_ref AS "segmentRef", message_id AS "messageId", reason, reason_text AS "reasonText", excluded_by_name AS "excludedByName", excluded_by_role AS "excludedByRole", excluded_at AS "excludedAt", restore_text AS "restoreText", restored_by_name AS "restoredByName", restored_by_role AS "restoredByRole", restored_at AS "restoredAt" FROM app.report_exclusions($1)';

async function readAll(tx: ActorTransaction, documentId: string): Promise<ReportExclusionRecord[]> {
  return (await tx.query<Record<string, unknown>>(LIST_SQL, [documentId])).rows.map((row) =>
    exclusionRecordOf(row, { target: targetOf(row) }),
  );
}

async function readOne(
  tx: ActorTransaction,
  documentId: string,
  id: string,
): Promise<ReportExclusionRecord> {
  const found = (await readAll(tx, documentId)).find((record) => record.exclusionId === id);
  if (found === undefined) throw new Malformed();
  return found;
}

export function createReportExclusions(withActor: WithActor): ReportExclusions {
  return {
    async list(token, documentId) {
      try {
        return await withWork(
          withActor,
          token,
          documentId,
          async (tx, { id }): Promise<ReportExclusionListOutcome> => ({
            status: "ok",
            exclusions: await readAll(tx, id),
          }),
        );
      } catch (thrown) {
        return exclusionFailureOf(thrown);
      }
    },
    async exclude(token, documentId, input) {
      const { target } = input;
      const segment = target.kind === "origin_segment" ? target : null;
      const match = target.kind === "assistant_match" ? target : null;
      try {
        return await withWork(
          withActor,
          token,
          documentId,
          async (tx, { id }): Promise<ReportExclusionWriteOutcome> => {
            const rows = (
              await tx.query<Record<string, unknown>>(
                'SELECT app.exclude_from_report($1, $2, $3::bigint, $4, $5::integer, $6::integer, $7, $8::uuid, $9, $10) AS "id"',
                [
                  id,
                  target.kind,
                  segment === null ? null : String(segment.revision),
                  segment?.blockId ?? null,
                  segment?.start ?? null,
                  segment?.end ?? null,
                  match?.segmentRef ?? null,
                  match?.messageId ?? null,
                  input.reason,
                  input.text,
                ],
              )
            ).rows;
            if (rows.length !== 1) throw new Malformed();
            return { status: "ok", exclusion: await readOne(tx, id, uuid(rows[0]!.id)) };
          },
        );
      } catch (thrown) {
        return exclusionFailureOf(thrown);
      }
    },
    async restore(token, documentId, exclusionId, reason) {
      try {
        return await withWork(
          withActor,
          token,
          documentId,
          async (tx, { id }): Promise<ReportExclusionWriteOutcome> => {
            const rows = (
              await tx.query<Record<string, unknown>>(
                'SELECT app.restore_to_report($1, $2::uuid, $3) AS "restoredAt"',
                [id, exclusionId, reason],
              )
            ).rows;
            if (rows.length !== 1) throw new Malformed();
            instant(rows[0]!.restoredAt);
            return { status: "ok", exclusion: await readOne(tx, id, exclusionId) };
          },
        );
      } catch (thrown) {
        return exclusionFailureOf(thrown);
      }
    },
  };
}
