// NF-A-MENTOR-PRIJENOS-SRV (Ductus#2071): the transfer of a leaving mentor's work, only through the
// RPCs of 20261223120000_mentorship_transfer.sql. The RPCs decide who may (a confirmed
// administrator of the session's institution) and raise ZD401, ZD403, ZD404 or ZD422; this file
// only checks the shape of their answers and maps rows to the contract shapes. Nothing here reads a
// text of a work, a grade or a measure of the writing.
import { withStates } from "../notifications/index.ts";
import type { WithActor } from "../index.ts";

export type TransferPreview = {
  readonly mentorships: readonly { mentorshipId: string; workType: string; startedAt: string }[];
  readonly committees: readonly { documentId: string; role: string }[];
  readonly courses: readonly {
    courseId: string;
    name: string;
    academicYear: string;
    holder: boolean;
  }[];
};
export type TransferOutcome = {
  readonly transferId: string | null;
  readonly mentorships: number;
  readonly committees: number;
};
export type MentorChangeRow = {
  readonly id: string;
  readonly kind: string;
  readonly targetId: string;
  readonly workType: string;
  readonly mentorName: { givenName: string; familyName: string } | null;
  readonly createdAt: string;
  readonly readAt: string | null;
};

type Query = { query: Parameters<Parameters<WithActor>[1]>[0]["query"] };

export const PREVIEW_SQL = `SELECT found, mentorships, committees, courses
  FROM app.mentorship_transfer_preview($1)`;
const TRANSFER_SQL = `SELECT transfer_id AS "transferId", mentorships, committees
  FROM app.transfer_mentorships($1, $2)`;
const CHANGES_SQL = `SELECT id, kind, target_id AS "targetId", work_type AS "workType",
       given_name AS "givenName", family_name AS "familyName",
       created_at AS "createdAt", read_at AS "readAt"
  FROM institution.list_mentor_change_notifications($1) ORDER BY created_at DESC, id DESC`;

const isList = (value: unknown): value is unknown[] => Array.isArray(value);

/**
 * The preview in one transaction, or null for a person who is not an account of the caller's
 * institution. Used by the preview route and, after a revocation, by the revocation route.
 */
export async function readTransferPreview(
  tx: Query,
  teacherId: string,
): Promise<TransferPreview | null> {
  const { rows } = await tx.query<Record<string, unknown>>(PREVIEW_SQL, [teacherId]);
  const row = rows[0];
  if (rows.length !== 1 || row === undefined || typeof row.found !== "boolean") {
    throw new Error("invalid mentorship transfer preview");
  }
  if (!row.found) return null;
  const { mentorships, committees, courses } = row;
  if (!isList(mentorships) || !isList(committees) || !isList(courses)) {
    throw new Error("invalid mentorship transfer preview");
  }
  return { mentorships, committees, courses } as TransferPreview;
}

const iso = (value: unknown): string | null => {
  if (value === null) return null;
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw new Error("invalid mentor change notification");
  }
  return value.toISOString();
};

export function createMentorshipTransferStore(withActor: WithActor) {
  return {
    preview: (token: string, teacherId: string) =>
      withActor(token, (tx) => readTransferPreview(tx, teacherId)),

    transfer: (token: string, fromId: string, toId: string) =>
      withActor(token, async (tx): Promise<TransferOutcome> => {
        const { rows } = await tx.query<Record<string, unknown>>(TRANSFER_SQL, [fromId, toId]);
        const row = rows[0];
        if (
          rows.length !== 1 ||
          row === undefined ||
          !(row.transferId === null || typeof row.transferId === "string") ||
          !Number.isInteger(row.mentorships) ||
          !Number.isInteger(row.committees)
        ) {
          throw new Error("invalid mentorship transfer result");
        }
        return {
          transferId: row.transferId,
          mentorships: row.mentorships as number,
          committees: row.committees as number,
        };
      }),

    /** Up to 51 rows (one more than a page), each with its archive and snooze. */
    mentorChanges: (token: string, before: string | null) =>
      withActor(token, async (tx) => {
        const { rows } = await tx.query<Record<string, unknown>>(CHANGES_SQL, [before]);
        const mapped: MentorChangeRow[] = rows.map((row) => ({
          id: String(row.id),
          kind: String(row.kind),
          targetId: String(row.targetId),
          workType: String(row.workType),
          mentorName:
            typeof row.givenName === "string" && typeof row.familyName === "string"
              ? { givenName: row.givenName, familyName: row.familyName }
              : null,
          createdAt: iso(row.createdAt)!,
          readAt: iso(row.readAt),
        }));
        return withStates(tx, mapped);
      }),
  };
}

export type MentorshipTransferStore = ReturnType<typeof createMentorshipTransferStore>;
