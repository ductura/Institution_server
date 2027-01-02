// SRV-ED42-PRIJEDLOZI (Ductus#2058, PITANJE ED-42; D-34, C-9, D-266 t. 1):
// the database port of a teacher's text suggestions (20261220190000). Each
// call is one withActor transaction over the RPCs of schema collaboration,
// which decide who may: a teacher of the work creates, the student owner and
// the teachers list the same rows, only the student owner decides, once.
// The answer is a closed status, never a database message or SQLSTATE.
//
// create reads the live state the teacher sees (read_live_state, which writes
// the teacher's access log), stores the suggestion bound to its hash and then
// checks that the anchor still selects exactly its quote there; a mismatch
// rolls the whole transaction back (conflict). decide("accept") hands the live
// state it was decided on to the caller's `apply` inside the same transaction
// and rolls the decision back when the suggestion no longer applies, so an
// accepted suggestion always came with its text. Nothing here writes the
// evidence or the live state. The text of the work never reaches a log or an
// error.
//
// E27 (20261231010000): reject takes an optional reason, which list answers to
// both sides with the rejected suggestion.
//
// NAS-PROTO-PODRIJETLO-SRV (20261223230000): in the same transaction accept
// records what the application is (record_suggestion_application): the hash
// of the live state it was decided on, the hash of the exact JCS bytes it
// answers, the node and the range of the inserted text. The record is refused
// unless the decision happened in this transaction, and a refused record
// rolls back the decision too. origins reads the ranges bound to exactly one
// revision (suggestion_origin_ranges); the binding itself happens with the
// student's evidence commit (commit-evidence.ts).
import {
  appliedRange,
  applySuggestion,
  isSuggestionAnchorAt,
  verifyVersionedDocumentSnapshot,
  type VersionedDocument,
  type SuggestionChange,
  type TextAnchor,
} from "../../domain/index.ts";
import { readTeacherLiveState, type ActorTransaction, type WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

export { isSuggestionAnchorAt } from "../../domain/index.ts";

export type SuggestionState = "pending" | "accepted" | "rejected";

/** The anchor a teacher's client sends, the six fields of a TextAnchor. */
export type SuggestionAnchorInput = {
  readonly nodeId: string;
  readonly quote: string;
  readonly prefix: string;
  readonly suffix: string;
  readonly startHint: number;
  readonly endHint: number;
};

export type SuggestionRow = {
  readonly suggestionId: string;
  readonly anchor: TextAnchor;
  readonly text: string;
  readonly state: SuggestionState;
  readonly isOwn: boolean;
  readonly baseHash: string;
  readonly createdWindow: string;
  readonly decidedWindow: string | null;
  /** Why the student owner rejected it (E27), only when it was given. */
  readonly rejectReason?: string;
};

/** The suggestion a student accepts, as the store keeps it, with the live state it was decided on. */
export type SuggestionToApply = {
  readonly suggestionId: string;
  readonly documentId: string;
  readonly anchor: TextAnchor;
  readonly text: string;
  readonly baseHash: string;
  readonly document: VersionedDocument;
};

/** What accept records of an application: the bytes answered and the change they carry. */
export type AppliedSuggestion = { readonly text: string; readonly change: SuggestionChange };

/** One range of a teacher's suggestion in a revision, UTF-16 units in the node's text. */
export type SuggestionOriginRange = {
  readonly suggestionId: string;
  readonly nodeId: string;
  readonly start: number;
  readonly end: number;
};

export type SuggestionRefusal = {
  readonly status:
    "unauthenticated" | "forbidden" | "not_found" | "invalid" | "conflict" | "unavailable";
};

export type Suggestions = {
  list(
    token: string,
    documentId: string,
  ): Promise<{ readonly status: "ok"; readonly suggestions: SuggestionRow[] } | SuggestionRefusal>;
  create(
    token: string,
    documentId: string,
    anchor: SuggestionAnchorInput,
    text: string,
    /** The same key answers the first suggestion again, without a second one. */
    requestKey?: string,
  ): Promise<
    | { readonly status: "ok"; readonly suggestionId: string; readonly baseHash: string }
    | SuggestionRefusal
  >;
  createShared(
    token: string,
    documentId: string,
    revision: number,
    anchor: SuggestionAnchorInput,
    text: string,
    requestKey?: string,
  ): Promise<{ status: "ok"; suggestionId: string; baseHash: string } | SuggestionRefusal>;
  /**
   * `apply` answers undefined when the suggestion no longer applies; the
   * decision is then rolled back. What it answers is recorded as the
   * application of the suggestion in the same transaction.
   */
  accept<T extends AppliedSuggestion>(
    token: string,
    suggestionId: string,
    apply: (suggestion: SuggestionToApply) => T | undefined,
  ): Promise<
    { readonly status: "ok"; readonly baseHash: string; readonly applied: T } | SuggestionRefusal
  >;
  /** `reason` is read by both sides with the suggestion; an invalid one leaves it pending. */
  reject(
    token: string,
    suggestionId: string,
    reason?: string,
  ): Promise<{ readonly status: "ok" } | SuggestionRefusal>;
  /** The ranges of accepted suggestions bound to exactly this revision of the work. */
  origins(
    token: string,
    documentId: string,
    revision: number,
  ): Promise<
    { readonly status: "ok"; readonly ranges: SuggestionOriginRange[] } | SuggestionRefusal
  >;
};

/**
 * The domain's applySuggestion over the state accept hands over: the exact
 * JCS text for the student's live.document.put and the recorded change, or
 * undefined when the quote no longer stands in one place.
 */
export function applySuggestionToLive(
  suggestion: SuggestionToApply,
): { readonly text: string; readonly change: SuggestionChange } | undefined {
  const outcome = applySuggestion(suggestion.document, {
    suggestionId: suggestion.suggestionId,
    documentId: suggestion.documentId,
    anchor: suggestion.anchor,
    text: suggestion.text,
    state: "pending",
  });
  return outcome.ok ? { text: outcome.text, change: outcome.change } : undefined;
}

const SQL = {
  read: "SELECT outcome, content_hash, body FROM collaboration.read_live_state($1, NULL)",
  takeKey: `SELECT outcome_id::text AS id, base_hash AS "baseHash"
    FROM collaboration.take_work_request_key('collaboration.suggestions', $1, $2::uuid, $3::jsonb)`,
  recordKey:
    "SELECT collaboration.record_work_request_key('collaboration.suggestions', $1, $2::uuid, $3::uuid)",
  create: "SELECT collaboration.create_suggestion($1, $2::jsonb, $3, $4)::text AS id",
  list: `SELECT suggestion_id::text AS "suggestionId", anchor, text, state, is_own AS "isOwn",
    base_hash AS "baseHash", created_window AS "createdWindow", decided_window AS "decidedWindow",
    reject_reason AS "rejectReason" FROM collaboration.list_suggestions_v2($1)`,
  decide: `SELECT document_id AS "documentId", anchor, text, live_hash AS "liveHash", live_body AS "liveBody"
    FROM collaboration.decide_suggestion($1::uuid, $2)`,
  reject: "SELECT collaboration.reject_suggestion($1::uuid, $2)",
  record:
    "SELECT collaboration.record_suggestion_application($1::uuid, $2, $3, $4, $5, $6)::text AS done",
  origins: `SELECT suggestion_id::text AS "suggestionId", node_id AS "nodeId", range_start AS "start",
    range_end AS "end" FROM collaboration.suggestion_origin_ranges($1, $2)`,
} as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;
const STATES: readonly string[] = ["pending", "accepted", "rejected"];

/** Thrown inside the transaction to roll it back with a closed status. */
class Refused extends Error {
  readonly status: SuggestionRefusal["status"];
  constructor(status: SuggestionRefusal["status"]) {
    super(status);
    this.status = status;
  }
}

/** The code of a database error; a getter or Proxy that throws has none. */
function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

const CODES = new Map<unknown, SuggestionRefusal["status"]>([
  ["ZD401", "unauthenticated"],
  ["ZD403", "forbidden"],
  ["ZD404", "not_found"],
  ["ZD409", "conflict"],
  ["ZD422", "invalid"],
]);

function refusal(thrown: unknown): SuggestionRefusal {
  if (thrown instanceof Refused) return { status: thrown.status };
  return { status: CODES.get(codeOf(thrown)) ?? "unavailable" };
}

const instant = (value: unknown): string => {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) throw new Refused("unavailable");
  return value.toISOString();
};

function isAnchor(value: unknown): value is TextAnchor {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const a = value as Record<string, unknown>;
  return (
    typeof a.nodeId === "string" &&
    typeof a.quote === "string" &&
    typeof a.prefix === "string" &&
    typeof a.suffix === "string" &&
    Number.isInteger(a.startHint) &&
    Number.isInteger(a.endHint)
  );
}

const offset = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;

function toRange(row: Record<string, unknown>): SuggestionOriginRange {
  const { suggestionId, nodeId, start, end } = row;
  if (
    typeof suggestionId !== "string" ||
    !UUID.test(suggestionId) ||
    typeof nodeId !== "string" ||
    !offset(start) ||
    !offset(end) ||
    end < start
  ) {
    throw new Refused("unavailable");
  }
  return { suggestionId, nodeId, start, end };
}

function toRow(row: Record<string, unknown>): SuggestionRow {
  if (
    typeof row.suggestionId !== "string" ||
    !UUID.test(row.suggestionId) ||
    !isAnchor(row.anchor) ||
    typeof row.text !== "string" ||
    typeof row.state !== "string" ||
    !STATES.includes(row.state) ||
    typeof row.isOwn !== "boolean" ||
    typeof row.baseHash !== "string" ||
    !HASH.test(row.baseHash)
  ) {
    throw new Refused("unavailable");
  }
  const decided = row.decidedWindow === null ? null : instant(row.decidedWindow);
  // Pending exactly when undecided, as the table's check.
  if ((row.state === "pending") !== (decided === null)) throw new Refused("unavailable");
  const reason = row.rejectReason;
  // Null or a text, and a text only on a rejected suggestion, as the table's check.
  if (reason !== null && (typeof reason !== "string" || row.state !== "rejected")) {
    throw new Refused("unavailable");
  }
  return {
    suggestionId: row.suggestionId,
    anchor: row.anchor,
    text: row.text,
    state: row.state as SuggestionState,
    isOwn: row.isOwn,
    baseHash: row.baseHash,
    createdWindow: instant(row.createdWindow),
    decidedWindow: decided,
    ...(reason === null ? {} : { rejectReason: reason }),
  };
}

/** The live document behind `body`, only as the exact versioned snapshot whose hash is `hash`. */
async function liveDocument(hash: unknown, body: unknown): Promise<VersionedDocument | undefined> {
  if (typeof hash !== "string" || !HASH.test(hash) || typeof body !== "string") return undefined;
  const snapshot = await verifyVersionedDocumentSnapshot(Buffer.from(body, "utf8"));
  return snapshot.ok && snapshot.sha256 === hash ? snapshot.document : undefined;
}

export async function readSharedSuggestionSnapshot(
  tx: ActorTransaction,
  documentId: string,
  revision: number,
) {
  const live = await readTeacherLiveState(tx, documentId, null);
  if (live.status === "unavailable") throw new Error("shared revision unavailable");
  if (live.status !== "state" || live.visibility !== "shared" || live.revision !== revision)
    return undefined;
  const snapshot = await verifyVersionedDocumentSnapshot(live.bytes);
  return snapshot.ok && snapshot.sha256 === live.hash
    ? { document: snapshot.document, hash: live.hash }
    : undefined;
}

export function createSuggestions(withActor: WithActor): Suggestions {
  async function run<T>(
    token: string,
    fn: (tx: ActorTransaction) => Promise<T>,
  ): Promise<T | SuggestionRefusal> {
    try {
      return await withActor(token, fn);
    } catch (thrown) {
      return refusal(thrown);
    }
  }
  async function runOfWork<T>(
    token: string,
    documentId: string,
    fn: (tx: ActorTransaction, workId: string) => Promise<T>,
  ): Promise<T | SuggestionRefusal> {
    try {
      return await withWork(withActor, token, documentId, (tx, work) => fn(tx, work.id));
    } catch (thrown) {
      return refusal(thrown);
    }
  }
  const rowsOf = async (tx: ActorTransaction, sql: string, params: unknown[]) =>
    (await tx.query<Record<string, unknown>>(sql, params)).rows;

  return {
    list: (token, documentId) =>
      runOfWork(token, documentId, async (tx, workId) => ({
        status: "ok" as const,
        suggestions: (await rowsOf(tx, SQL.list, [workId])).map(toRow),
      })),

    create: (token, documentId, anchor, text, requestKey) =>
      runOfWork(token, documentId, async (tx, workId) => {
        if (requestKey !== undefined) {
          const content = JSON.stringify({ anchor, text });
          const taken = await rowsOf(tx, SQL.takeKey, [workId, requestKey, content]);
          const first = taken.length === 1 ? taken[0]! : undefined;
          if (first === undefined) throw new Refused("unavailable");
          if (first.id !== null) {
            if (typeof first.id !== "string" || typeof first.baseHash !== "string") {
              throw new Refused("unavailable");
            }
            return { status: "ok" as const, suggestionId: first.id, baseHash: first.baseHash };
          }
        }
        let read: Record<string, unknown>[];
        try {
          read = await rowsOf(tx, SQL.read, [workId]);
        } catch (thrown) {
          // read_live_state answers "no relation" with ZD403: the same as a missing work.
          if (codeOf(thrown) === "ZD403") throw new Refused("not_found");
          throw thrown;
        }
        const live = read.length === 1 ? read[0]! : undefined;
        // Nothing published, or the submitted text: create_suggestion decides
        // (403 for the owner, 409 otherwise) on a hash no state has.
        const outcome = live?.outcome;
        if (outcome !== "state" && outcome !== "empty" && outcome !== "submitted") {
          throw new Refused("unavailable");
        }
        const hash =
          outcome === "state" && typeof live?.content_hash === "string"
            ? live.content_hash
            : "0".repeat(64);
        const created = await rowsOf(tx, SQL.create, [workId, JSON.stringify(anchor), text, hash]);
        const id = created.length === 1 ? created[0]!.id : undefined;
        if (typeof id !== "string" || !UUID.test(id)) throw new Refused("unavailable");
        // Only the verified document whose replaceable anchor still stands takes the suggestion.
        const document = await liveDocument(live?.content_hash, live?.body);
        if (document === undefined || !isSuggestionAnchorAt(document, anchor)) {
          throw new Refused("conflict");
        }
        if (requestKey !== undefined) {
          await rowsOf(tx, SQL.recordKey, [workId, requestKey, id]);
        }
        return { status: "ok" as const, suggestionId: id, baseHash: hash };
      }),

    createShared: (token, documentId, revision, anchor, text, requestKey) =>
      runOfWork(token, documentId, async (tx, workId) => {
        const snapshot = await readSharedSuggestionSnapshot(tx, workId, revision);
        if (snapshot === undefined || !isSuggestionAnchorAt(snapshot.document, anchor))
          throw new Refused("conflict");
        const hash = snapshot.hash;
        if (requestKey !== undefined) {
          const rows = await rowsOf(tx, SQL.takeKey, [
            workId,
            requestKey,
            JSON.stringify({ anchor, text, revision, sharedHash: hash }),
          ]);
          const first = rows.length === 1 ? rows[0] : undefined;
          if (first === undefined) throw new Refused("unavailable");
          if (first.id !== null) {
            if (typeof first.id !== "string" || !UUID.test(first.id) || first.baseHash !== hash)
              throw new Refused("unavailable");
            return { status: "ok" as const, suggestionId: first.id, baseHash: hash };
          }
        }
        const rows = await rowsOf(
          tx,
          "SELECT collaboration.create_shared_suggestion($1,$2,$3::jsonb,$4,$5)::text AS id",
          [workId, revision, JSON.stringify(anchor), text, hash],
        );
        const id = rows.length === 1 ? rows[0]?.id : undefined;
        if (typeof id !== "string" || !UUID.test(id)) throw new Refused("unavailable");
        if (requestKey !== undefined) await rowsOf(tx, SQL.recordKey, [workId, requestKey, id]);
        return { status: "ok" as const, suggestionId: id, baseHash: hash };
      }),

    accept: (token, suggestionId, apply) =>
      run(token, async (tx) => {
        const rows = await rowsOf(tx, SQL.decide, [suggestionId, "accept"]);
        const row = rows.length === 1 ? rows[0]! : undefined;
        if (row === undefined || typeof row.documentId !== "string" || !isAnchor(row.anchor)) {
          throw new Refused("unavailable");
        }
        if (typeof row.text !== "string") throw new Refused("unavailable");
        const document = await liveDocument(row.liveHash, row.liveBody);
        // Unverified live bytes never take a suggestion.
        if (document === undefined) throw new Refused("conflict");
        const applied = apply({
          suggestionId,
          documentId: row.documentId,
          anchor: row.anchor,
          text: row.text,
          baseHash: row.liveHash as string,
          document,
        });
        if (applied === undefined) throw new Refused("conflict");
        // The application as recorded: the answered bytes must be the
        // canonical snapshot of this version whose hash is the result.
        const result = await verifyVersionedDocumentSnapshot(Buffer.from(applied.text, "utf8"));
        if (!result.ok || result.document.schemaVersion !== document.schemaVersion)
          throw new Refused("unavailable");
        const range = appliedRange(applied.change);
        await rowsOf(tx, SQL.record, [
          suggestionId,
          row.liveHash,
          result.sha256,
          range.nodeId,
          range.start,
          range.end,
        ]);
        return { status: "ok" as const, baseHash: row.liveHash as string, applied };
      }),

    reject: (token, suggestionId, reason) =>
      run(token, async (tx) => {
        await rowsOf(tx, SQL.reject, [suggestionId, reason ?? null]);
        return { status: "ok" as const };
      }),

    origins: (token, documentId, revision) =>
      runOfWork(token, documentId, async (tx, workId) => ({
        status: "ok" as const,
        ranges: (await rowsOf(tx, SQL.origins, [workId, revision])).map(toRange),
      })),
  };
}
