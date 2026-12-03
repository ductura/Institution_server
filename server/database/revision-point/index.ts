// SRV-ED-VERZIJA-TOCKA (B74, "Spremi točku"): the database port of the name
// of a saved point (app.record_revision_point, 20261221390000). The student
// who owns a work sends only the name; the database keeps it against the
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
) => Promise<RevisionPointRecord>;

const SQL = "SELECT outcome, revision::text AS revision FROM app.record_revision_point($1, $2)";
const REVISION = /^[1-9][0-9]{0,15}$/;
/** The longest name in code points, as the contract (POINT_NAME_MAX) and the table's check. */
export const POINT_NAME_LIMIT = 80;

/** A control character (C0, DEL, C1) or a bidi embedding, override or isolate. */
function isRefused(point: number): boolean {
  return (
    point <= 0x1f ||
    (point >= 0x7f && point <= 0x9f) ||
    (point >= 0x202a && point <= 0x202e) ||
    (point >= 0x2066 && point <= 0x2069)
  );
}

/**
 * The name as the contract and the table's check accept it: NFC, 1 to 80 code
 * points, no refused character and no space at either end (Unicode spaces too,
 * as trim). A name the table could hold always passes, so no stored row can
 * turn the versions page into 503.
 */
export function isPointName(name: unknown): name is string {
  if (typeof name !== "string" || name.trim() !== name || /[\uD800-\uDFFF]/u.test(name))
    return false;
  if (name.normalize("NFC") !== name) return false;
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

export function createRevisionPoint(withActor: WithActor): RevisionPoint {
  return async (token, documentId, name) => {
    if (!isPointName(name)) return { status: "invalid" };
    let rows: Record<string, unknown>[];
    try {
      rows = (
        await withActor(token, (tx) => tx.query<Record<string, unknown>>(SQL, [documentId, name]))
      ).rows;
    } catch (error) {
      const code = codeOf(error);
      if (code === "ZD401") return { status: "unauthenticated" };
      if (code === "ZD422") return { status: "invalid" };
      return { status: "unavailable" };
    }
    const row = rows.length === 1 ? rows[0] : undefined;
    const outcome = row?.outcome;
    const revision = row?.revision;
    if (outcome === "not_found" && revision === null) return { status: "not_found" };
    if (outcome === "no_saved_revision" && revision === null) return { status: "ok", outcome };
    if (outcome !== "saved" && outcome !== "already_saved") return { status: "unavailable" };
    const number = typeof revision === "string" && REVISION.test(revision) ? Number(revision) : NaN;
    if (!Number.isSafeInteger(number)) return { status: "unavailable" };
    return { status: "ok", outcome, revision: number };
  };
}
