// ARH-D2 (decision D-299): the trash of a student's drafts and the decided
// deletion of a submitted work, over the RPCs of migration 20261226380000.
// Nothing is erased here: a draft gets a purge deadline and a request gets a
// decision. A work that does not exist and one the caller may not touch are the
// same not_found.
import type { WithActor } from "../index.ts";
import { shownWorkIds } from "../work-ref/index.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REQUEST_STATES = ["pending", "approved", "rejected"] as const;

export type WorkDeletionState = (typeof REQUEST_STATES)[number];
export type TrashedDraft = { documentId: string; trashedAt: string; purgeAfter: string };
export type OwnDeletionRequest = {
  requestId: string;
  documentId: string;
  reason: string;
  state: WorkDeletionState;
  createdAt: string;
  /** Null while the request waits for a decision. */
  decidedAt: string | null;
};
export type PendingDeletionRequest = {
  requestId: string;
  documentId: string;
  requesterId: string;
  reason: string;
  createdAt: string;
};

export type WorkDeletionRefusal = {
  status:
    | "unauthenticated"
    | "forbidden"
    | "not_found"
    | "conflict"
    | "expired"
    | "invalid"
    | "unavailable";
};

export type WorkDeletion = {
  trash(
    token: string,
    documentId: string,
  ): Promise<
    | { status: "ok"; outcome: "trashed" | "already_trashed"; purgeAfter: string }
    | WorkDeletionRefusal
  >;
  restore(
    token: string,
    documentId: string,
  ): Promise<{ status: "ok"; outcome: "restored" } | WorkDeletionRefusal>;
  trashed(token: string): Promise<{ status: "ok"; drafts: TrashedDraft[] } | WorkDeletionRefusal>;
  request(
    token: string,
    documentId: string,
    reason: string,
  ): Promise<
    | {
        status: "ok";
        outcome: "requested" | "already_pending" | "already_approved";
        requestId: string;
      }
    | WorkDeletionRefusal
  >;
  own(
    token: string,
  ): Promise<{ status: "ok"; requests: OwnDeletionRequest[] } | WorkDeletionRefusal>;
  pending(
    token: string,
  ): Promise<{ status: "ok"; requests: PendingDeletionRequest[] } | WorkDeletionRefusal>;
  approve(
    token: string,
    requestId: string,
  ): Promise<{ status: "ok"; outcome: "approved" } | WorkDeletionRefusal>;
  reject(
    token: string,
    requestId: string,
  ): Promise<{ status: "ok"; outcome: "rejected" } | WorkDeletionRefusal>;
};

type Row = Record<string, unknown>;

/** SQLSTATE an RPC raises, by the refusal it means. */
const RAISED: ReadonlyMap<unknown, WorkDeletionRefusal["status"]> = new Map([
  ["ZD401", "unauthenticated"],
  ["ZD403", "forbidden"],
  ["ZD422", "invalid"],
] as const);

/** Outcome an RPC returns in place of a success, by the refusal it means. */
const RETURNED: ReadonlyMap<unknown, WorkDeletionRefusal["status"]> = new Map([
  ["unauthenticated", "unauthenticated"],
  ["not_found", "not_found"],
  ["submitted", "conflict"],
  ["not_trashed", "conflict"],
  ["not_submitted", "conflict"],
  ["already_decided", "conflict"],
  ["expired", "expired"],
] as const);

/** An answer the database contract does not allow is unavailable, never a guess. */
class BadAnswer extends Error {}

function text(value: unknown): string {
  if (typeof value !== "string" || value === "") throw new BadAnswer("text");
  return value;
}

function uuid(value: unknown): string {
  if (typeof value !== "string" || !UUID.test(value)) throw new BadAnswer("uuid");
  return value;
}

function instant(value: unknown): string {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) throw new BadAnswer("instant");
  return value.toISOString();
}

function oneOf<const T extends string>(value: unknown, allowed: readonly T[]): T {
  const found = allowed.find((candidate) => candidate === value);
  if (found === undefined) throw new BadAnswer("value");
  return found;
}

async function guarded<T>(work: () => Promise<T>): Promise<T | WorkDeletionRefusal> {
  try {
    return await work();
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    return { status: RAISED.get(code) ?? "unavailable" };
  }
}

export function createWorkDeletion(withActor: WithActor): WorkDeletion {
  async function rows(token: string, sql: string, params: readonly unknown[]): Promise<Row[]> {
    return (await withActor(token, (tx) => tx.query<Row>(sql, [...params]))).rows;
  }

  /** Runs an RPC that answers exactly one row with an outcome. */
  function decide<T>(
    token: string,
    sql: string,
    params: readonly unknown[],
    success: (row: Row) => T,
  ): Promise<T | WorkDeletionRefusal> {
    return guarded(async () => {
      const [row, ...rest] = await rows(token, sql, params);
      if (row === undefined || rest.length > 0) throw new BadAnswer("rows");
      const refusal = RETURNED.get(row.outcome);
      return refusal === undefined ? success(row) : { status: refusal };
    });
  }

  /**
   * Reads a list of the caller. The RPC answers no rows both to a caller with
   * nothing and to a dead session, so the actor is read in the same statement.
   * app.current_actor() always answers one row, with nulls for a dead session,
   * so `live` tells the two apart; a live row without an id is an empty list.
   */
  function ownList<T>(
    token: string,
    sql: string,
    item: (row: Row) => T,
  ): Promise<{ items: T[] } | WorkDeletionRefusal> {
    return guarded<{ items: T[] } | WorkDeletionRefusal>(async () => {
      const found = await rows(token, sql, []);
      const [first] = found;
      if (first === undefined) throw new BadAnswer("rows");
      if (first.live !== true) return { status: "unauthenticated" };
      if (found.length === 1 && first.documentId === null) return { items: [] };
      return { items: found.map(item) };
    });
  }

  return {
    trash: (token, documentId) =>
      decide(
        token,
        `SELECT outcome, purge_after AS "purgeAfter" FROM app.trash_draft($1)`,
        [documentId],
        (row) => ({
          status: "ok",
          outcome: oneOf(row.outcome, ["trashed", "already_trashed"]),
          purgeAfter: instant(row.purgeAfter),
        }),
      ),
    restore: (token, documentId) =>
      decide(token, "SELECT outcome FROM app.restore_draft($1)", [documentId], (row) => ({
        status: "ok",
        outcome: oneOf(row.outcome, ["restored"]),
      })),
    async trashed(token) {
      const list = await ownList(
        token,
        `SELECT (a.user_id IS NOT NULL AND a.institution_id IS NOT NULL) AS live,
                t.document_id AS "documentId", t.trashed_at AS "trashedAt",
                t.purge_after AS "purgeAfter"
           FROM app.current_actor() a
           LEFT JOIN app.trashed_drafts() t ON true
          ORDER BY t.trashed_at DESC, t.document_id`,
        (row) => ({
          documentId: text(row.documentId),
          trashedAt: instant(row.trashedAt),
          purgeAfter: instant(row.purgeAfter),
        }),
      );
      return "items" in list ? { status: "ok", drafts: list.items } : list;
    },
    request: (token, documentId, reason) =>
      decide(
        token,
        `SELECT outcome, request_id::text AS "requestId" FROM app.request_work_deletion($1, $2)`,
        [documentId, reason],
        (row) => ({
          status: "ok",
          outcome: oneOf(row.outcome, ["requested", "already_pending", "already_approved"]),
          requestId: uuid(row.requestId),
        }),
      ),
    async own(token) {
      const list = await ownList(
        token,
        `SELECT (a.user_id IS NOT NULL AND a.institution_id IS NOT NULL) AS live,
                r.id::text AS "requestId", r.document_id AS "documentId", r.reason, r.state,
                r.created_at AS "createdAt", r.decided_at AS "decidedAt"
           FROM app.current_actor() a
           LEFT JOIN app.my_work_deletion_requests() r ON true
          ORDER BY r.created_at DESC, r.id`,
        (row) => ({
          requestId: uuid(row.requestId),
          documentId: text(row.documentId),
          reason: text(row.reason),
          state: oneOf(row.state, REQUEST_STATES),
          createdAt: instant(row.createdAt),
          decidedAt: row.decidedAt === null ? null : instant(row.decidedAt),
        }),
      );
      return "items" in list ? { status: "ok", requests: list.items } : list;
    },
    pending: (token) =>
      guarded(async () => ({
        status: "ok",
        requests: await withActor(token, async (tx) => {
          const { rows: found } = await tx.query<Row>(
            `SELECT id::text AS "requestId", document_id AS "documentId",
                    requester_id::text AS "requesterId", reason, created_at AS "createdAt"
               FROM app.pending_work_deletions()
              ORDER BY created_at, id`,
          );
          const requests = found.map((row) => ({
            requestId: uuid(row.requestId),
            documentId: text(row.documentId),
            requesterId: uuid(row.requesterId),
            reason: text(row.reason),
            createdAt: instant(row.createdAt),
          }));
          // A request names the student of the work. An administrator who also teaches the
          // assignment while its works go under a label does not get it; one who does not teach
          // it has no label to be shown, and gets the request as it is.
          const shown = await shownWorkIds(
            tx,
            requests.map(({ documentId }) => documentId),
          );
          return requests.filter(
            ({ documentId }) => (shown.get(documentId) ?? documentId) === documentId,
          );
        }),
      })),
    approve: (token, requestId) =>
      decide(token, "SELECT outcome FROM app.approve_work_deletion($1)", [requestId], (row) => ({
        status: "ok",
        outcome: oneOf(row.outcome, ["approved"]),
      })),
    reject: (token, requestId) =>
      decide(token, "SELECT outcome FROM app.reject_work_deletion($1)", [requestId], (row) => ({
        status: "ok",
        outcome: oneOf(row.outcome, ["rejected"]),
      })),
  };
}
