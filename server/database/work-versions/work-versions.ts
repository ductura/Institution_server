// The versions of one work, for its owner and the teacher of its assignment
// (SRV-9A, Ductus#2028; Ductus docs/PRODUCT.md §5 rule 7, N-11): the saved
// points of the document (checkpoints) and its submission, newest first, one
// page at a time. Who asks comes only from the session token bound into
// withActor; app.read_work_versions decides access with the replay's
// relation (collaboration.document_scope and actor_role), answers one
// not_found row for every refusal and a missing work alike (C-23), cuts the
// checkpoints at the submitted revision as the replay does and writes the
// teacher's row of the access log in the same transaction. Nothing here
// writes. The answer names no text, hash, submission id or exact time: a
// version has a kind, a revision and a whole minute (D-24), and a submission
// whether it came after the deadline. Every row is checked before it leaves
// this folder; one it cannot vouch for answers for the whole page. A
// checkpoint that restored an earlier revision names it (INT-21 C,
// 20261214100000): the database recorded it against a later revision of the
// same student with the same committed text. A checkpoint the student named
// ("Spremi točku", SRV-ED-VERZIJA-TOCKA, 20261221430000) carries that name:
// app.read_work_version_points, in the same statement, with the access of
// the versions read and its cut at the submission.
import type { WithActor } from "../index.ts";
import { isPointName } from "../revision-point/index.ts";
import { withWork, workNamesWithheld } from "../work-ref/index.ts";

/** The most versions in one page; the function returns one more to tell that more follow. */
export const WORK_VERSIONS_PAGE_SIZE = 200;

export type WorkVersionsItem =
  | {
      readonly kind: "checkpoint";
      readonly revision: number;
      readonly savedMinute: string;
      /** The earlier revision whose text this checkpoint restored; absent when none. */
      readonly restoredFromRevision?: number;
      /** The name the student gave this saved point; absent when none. */
      readonly name?: string;
    }
  | {
      readonly kind: "submission";
      readonly revision: number;
      /** The request instant on a whole minute (D-24). */
      readonly savedMinute: string;
      readonly afterDeadline: boolean;
    };

export type WorkVersionsPage =
  | {
      readonly status: "found";
      /** Newest first: revision descending, a submission before the checkpoint of its revision. */
      readonly versions: readonly WorkVersionsItem[];
      /** The `beforeRevision` of the next page, or null when this is the last one. */
      readonly nextBeforeRevision: number | null;
      /** Only the first visible row can match the current display. */
      readonly shownRevision?: number;
      /**
       * Present while the names of the assignment are hidden from this caller (ARH-S8c): the answer
       * must then leave out the minute and the lateness of the submission.
       */
      readonly withheld?: true;
    }
  | { readonly status: "not_found" | "unauthenticated" | "invalid_input" }
  /** The reason is a closed code for the server's own record, never for the answer. */
  | { readonly status: "unavailable"; readonly reason: "rows_malformed" };

/** One page of the versions of `documentId` for the session `token`. */
export type WorkVersionsReader = (
  token: string,
  documentId: string,
  beforeRevision: number | null,
  snapshot?: { readonly submitted: boolean; readonly hash: string },
) => Promise<WorkVersionsPage>;

type Row = Record<string, unknown>;

// One statement: the versions read (access, cut, the teacher's access log row)
// runs once, then the names of its checkpoints, joined in the page order.
const PLAIN = `SELECT r.*, false AS shown FROM app.read_work_versions($1, $2::bigint) WITH ORDINALITY
      AS r (outcome, kind, revision, saved_minute, after_deadline, restored_from_revision, n)`;
const SHOWN = `SELECT * FROM app.read_shown_versions($1, $2::boolean, $3::text) WITH ORDINALITY
      AS r (outcome, kind, revision, saved_minute, after_deadline, restored_from_revision, shown, n)`;
const statement = (shown: boolean) => `WITH v AS MATERIALIZED (
    ${shown ? SHOWN : PLAIN}
  ), p AS MATERIALIZED (
    SELECT q.revision, q.name FROM app.read_work_version_points($1,
      (SELECT coalesce(array_agg(v.revision), '{}') FROM v WHERE v.outcome = 'found' AND v.kind = 'checkpoint')) q
     WHERE q.outcome = 'found'
  )
  SELECT v.outcome, v.kind, v.revision::text AS revision, v.saved_minute AS "savedMinute",
    v.after_deadline AS "afterDeadline", v.restored_from_revision::text AS "restoredFromRevision",
    p.name AS "pointName", v.shown
  FROM v LEFT JOIN p ON v.kind = 'checkpoint' AND p.revision = v.revision
  ORDER BY v.n`;
// int8 travels as text; revision 0 is the empty document and never a version.
const REVISION = /^[1-9][0-9]{0,15}$/;
const MALFORMED = { status: "unavailable", reason: "rows_malformed" } as const;

/** The code of a database error; a getter or Proxy that throws has none. */
function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

/** null, or a safe integer of at least 2: below 2 no version can follow. */
function isBeforeRevision(value: unknown): value is number | null {
  return value === null || (Number.isSafeInteger(value) && (value as number) >= 2);
}

/**
 * The restored revision of a row: absent (undefined: a reader that does not
 * select it, or null), a revision below `revision`, or null when malformed.
 */
function restoredFromOf(value: unknown, revision: number): number | undefined | null {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !REVISION.test(value)) return null;
  const from = Number(value);
  return Number.isSafeInteger(from) && from < revision ? from : null;
}

/** One `found` row as a version, or null when it is not what the function returns. */
export function versionOf(row: Row): WorkVersionsItem | null {
  const { kind, savedMinute: minute, afterDeadline } = row;
  if (row.outcome !== "found" || typeof row.revision !== "string") return null;
  if (!REVISION.test(row.revision)) return null;
  const revision = Number(row.revision);
  if (
    !Number.isSafeInteger(revision) ||
    !(minute instanceof Date) ||
    !Number.isFinite(minute.getTime()) ||
    minute.getTime() % 60_000 !== 0
  ) {
    return null;
  }
  const savedMinute = minute.toISOString();
  const restoredFrom = restoredFromOf(row.restoredFromRevision, revision);
  if (restoredFrom === null) return null;
  const named = row.pointName ?? undefined;
  if (named !== undefined && (kind !== "checkpoint" || !isPointName(named))) return null;
  const name = named as string | undefined;
  if (kind === "checkpoint" && afterDeadline === null) {
    return {
      kind,
      revision,
      savedMinute,
      ...(restoredFrom === undefined ? {} : { restoredFromRevision: restoredFrom }),
      ...(name === undefined ? {} : { name }),
    };
  }
  if (kind === "submission" && typeof afterDeadline === "boolean" && restoredFrom === undefined) {
    return { kind, revision, savedMinute, afterDeadline };
  }
  return null;
}

/** Order inside one revision: the submission first. */
const RANK = { submission: 0, checkpoint: 1 } as const;

/** True when `next` comes strictly after `previous` in the page order. */
function follows(previous: WorkVersionsItem, next: WorkVersionsItem): boolean {
  if (next.revision !== previous.revision) return next.revision < previous.revision;
  return RANK[next.kind] > RANK[previous.kind];
}

/**
 * The rows of one call as a page. A single `not_found` or `empty` row is that
 * answer; otherwise every row must be a version below `beforeRevision`, in
 * strict page order, with at most one submission and at most one row beyond
 * the page size. The extra row only says that more follow: the page ends
 * before the revision it shares with the last kept row, so a revision is
 * never split across two pages.
 */
export function pageOf(rows: readonly Row[], beforeRevision: number | null): WorkVersionsPage {
  if (rows.length === 1 && rows[0]?.outcome === "not_found") return { status: "not_found" };
  if (rows.length === 1 && rows[0]?.outcome === "empty") {
    return { status: "found", versions: [], nextBeforeRevision: null };
  }
  if (rows.length === 0 || rows.length > WORK_VERSIONS_PAGE_SIZE + 1) return MALFORMED;
  const versions: WorkVersionsItem[] = [];
  for (const row of rows) {
    const version = versionOf(row);
    const previous = versions.at(-1);
    if (
      version === null ||
      (beforeRevision !== null && version.revision >= beforeRevision) ||
      (previous !== undefined && !follows(previous, version)) ||
      (version.kind === "submission" && versions.some((seen) => seen.kind === "submission"))
    ) {
      return MALFORMED;
    }
    versions.push(version);
  }
  if (versions.length <= WORK_VERSIONS_PAGE_SIZE) {
    return { status: "found", versions, nextBeforeRevision: null };
  }
  const boundary = (versions.at(-1) as WorkVersionsItem).revision;
  const kept = versions.slice(0, WORK_VERSIONS_PAGE_SIZE).filter((v) => v.revision !== boundary);
  return {
    status: "found",
    versions: kept,
    nextBeforeRevision: (kept.at(-1) as WorkVersionsItem).revision,
  };
}

/** The reader over main's application withActor; the token is only presented, never a parameter. */
export function createWorkVersionsReader(withActor: WithActor): WorkVersionsReader {
  return async (token, documentId, beforeRevision, snapshot) => {
    if (!isBeforeRevision(beforeRevision)) return { status: "invalid_input" };
    const probe = beforeRevision === null ? snapshot : undefined;
    const rest = probe ? [probe.submitted, probe.hash] : [beforeRevision];
    let rows: Row[];
    let withheld: boolean;
    try {
      [rows, withheld] = await withWork(withActor, token, documentId, async (tx, { id }) => {
        const read = (await tx.query<Row>(statement(!!probe), [id, ...rest])).rows;
        const refused = read[0]?.outcome === "not_found";
        return [read, !refused && (await workNamesWithheld(tx, id))] as const;
      });
    } catch (error) {
      // ZD401: no open session (DAN-85). Anything else is the route's 503.
      if (codeOf(error) === "ZD401") return { status: "unauthenticated" };
      throw error;
    }
    const found = pageOf(rows, beforeRevision);
    const page: WorkVersionsPage =
      withheld && found.status === "found" ? { ...found, withheld } : found;
    if (!probe || page.status !== "found" || rows[0]?.shown !== true) return page;
    const first = page.versions[0];
    if (!first || first.kind !== (probe.submitted ? "submission" : "checkpoint")) return page;
    return { ...page, shownRevision: first.revision };
  };
}
