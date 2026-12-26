// SRV-ED-VERZIJA-TOCKA (B74, "Spremi točku"): the database port of the name
// of a saved point (app.record_revision_point, 20261221430000). The student
// who owns a work names a point. The database keeps it against the
// revision the work is at now and never against a revision the client names.
// One name per revision: a second save at the same revision keeps the first
// (already_saved). Every refusal of access, an unknown and a malformed work
// are one not_found row (C-23). The answer names the revision the name is
// against.
import type { WithActor } from "../index.ts";

export type RevisionPointRecord =
  | {
      readonly status: "ok";
      readonly outcome: "saved" | "already_saved";
      /** The revision the name is against: the one the work was at. */
      readonly revision: number;
    }
  | { readonly status: "ok"; readonly outcome: "no_saved_revision" }
  | { readonly status: "unauthenticated" | "not_found" | "invalid" | "unavailable" };

/** The owner names the revision the work is saved at now. */
export type RevisionPoint = (
  token: string,
  documentId: string,
  name: string,
  /** ARH-S9b: the key of one press of the button, in lower case; absent means a new request. */
  requestKey?: string,
  /** A precondition only. The database still chooses the revision. */
  expectedRevision?: number,
) => Promise<RevisionPointRecord>;

const SQL = "SELECT outcome, revision::text AS revision FROM app.record_revision_point($1, $2)";
const SQL_WITH_KEY =
  "SELECT outcome, revision::text AS revision FROM app.record_revision_point_with_key($1, $2::uuid, $3)";
const REVISION = /^[1-9][0-9]{0,15}$/;
/** The longest name in code points, as the contract (POINT_NAME_MAX) and the table's check. */
export const POINT_NAME_LIMIT = 80;

/** A control character (C0, DEL or C1) or a bidi control or isolate (as work_plan). */
function isRefused(point: number): boolean {
  return (
    point <= 0x1f ||
    (point >= 0x7f && point <= 0x9f) ||
    (point >= 0x202a && point <= 0x202e) ||
    (point >= 0x2066 && point <= 0x2069)
  );
}

/**
 * The name as the contract and the table's check accept it: NFC, no control
 * character, no bidi control and no space at either end (the Unicode spaces
 * String.prototype.trim removes, which the table's check lists one by one).
 */
export function isPointName(name: unknown): name is string {
  if (
    typeof name !== "string" ||
    name.trim() !== name ||
    /[\uD800-\uDFFF]/u.test(name) ||
    name.normalize("NFC") !== name
  )
    return false;
  const points = [...name];
  if (points.length < 1 || points.length > POINT_NAME_LIMIT) return false;
  return points.every((point) => !isRefused(point.codePointAt(0) as number));
}

function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

class RevisionMismatch extends Error {}

// Check the answer before withActor commits. An unrecognised answer must also
// roll back since the function may already have written the name.
function readPoint(
  rows: Record<string, unknown>[],
  expectedRevision?: number,
): RevisionPointRecord {
  const row = rows.length === 1 ? rows[0] : undefined;
  const outcome = row?.outcome;
  const revision = row?.revision;
  if (outcome === "not_found" && revision === null) return { status: "not_found" };
  if (outcome === "no_saved_revision" && revision === null) {
    if (expectedRevision !== undefined) throw new RevisionMismatch();
    return { status: "ok", outcome };
  }
  const number = typeof revision === "string" && REVISION.test(revision) ? Number(revision) : NaN;
  if ((outcome !== "saved" && outcome !== "already_saved") || !Number.isSafeInteger(number)) {
    throw new Error("Unexpected revision point response");
  }
  if (expectedRevision !== undefined && number !== expectedRevision) throw new RevisionMismatch();
  return { status: "ok", outcome, revision: number };
}

export function createRevisionPoint(withActor: WithActor): RevisionPoint {
  return async (token, documentId, name, requestKey, expectedRevision) => {
    if (!isPointName(name)) return { status: "invalid" };
    if (
      expectedRevision !== undefined &&
      (requestKey !== undefined || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1)
    )
      return { status: "invalid" };
    try {
      return await withActor(token, async (tx) => {
        const { rows } =
          requestKey === undefined
            ? await tx.query<Record<string, unknown>>(SQL, [documentId, name])
            : await tx.query<Record<string, unknown>>(SQL_WITH_KEY, [documentId, requestKey, name]);
        return readPoint(rows, expectedRevision);
      });
    } catch (error) {
      if (error instanceof RevisionMismatch) return { status: "invalid" };
      const code = codeOf(error);
      if (code === "ZD401") return { status: "unauthenticated" };
      // ZD409 is only the request key with another name; the route declares no 409.
      if (code === "ZD422" || code === "ZD409") return { status: "invalid" };
      return { status: "unavailable" };
    }
  };
}
