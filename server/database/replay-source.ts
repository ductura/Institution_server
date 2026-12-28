// The source of one replay (DAN-818, VS-1 narrow cut, step 4). Port of Ductus
// src/server/evidence/replay-route.ts sessionReplaySource and
// src/server/projection/process-summary.ts sourceResult at 333e163, without a
// change of logic: app.read_replay_source and app.read_replay_checkpoints run
// under withActor, so access is decided by the database (RLS, C-23) and the
// institution of a found record comes from its row, never from the request.
// Rows become camelCase only here.
import { isInstitutionId, isSha256Hex } from "../domain/index.ts";

import type { WithActor } from "./with-actor.ts";
import { withWork } from "./work-ref/index.ts";

export type ReplayHead = { segmentHash: string; segmentCount: number };

export type ReplaySourceResult =
  | {
      status: "found";
      institutionId: string;
      evidencePackageId: string;
      /** The last listed segment, or null for a record with none. */
      head: ReplayHead | null;
      segmentHashes: string[];
      /** The real id of the work, which its segments name. It never leaves the server. */
      documentId: string;
      /** True while the caller knows the work only by its label (ARH-S8c-3e). */
      withheld: boolean;
    }
  | { status: "not_found" | "unauthenticated" }
  /** The reason is a closed code for the server's own record, never for the answer. */
  | { status: "unavailable"; reason: string };

export type ReplayCheckpointsResult =
  | { status: "found"; texts: ReadonlyMap<string, string> }
  | { status: "unauthenticated" }
  | { status: "unavailable"; reason: string };

/**
 * Where a replay is read from, bound to one session. One record for every
 * viewer, refusal that looks like absence, and the submission cut. A hash
 * with no checkpoint text is absent from the map, never an error.
 */
export type ReplaySource = {
  readSource(documentId: string): Promise<ReplaySourceResult>;
  /** `contentHashes` are 1 to 512 distinct lowercase SHA-256 hex strings. */
  readCheckpoints(
    documentId: string,
    contentHashes: readonly string[],
  ): Promise<ReplayCheckpointsResult>;
};

const SOURCE_SQL =
  "SELECT outcome, institution_id, evidence_package_id, segment_hashes FROM app.read_replay_source($1)";
const CHECKPOINTS_SQL =
  "SELECT content_hash, body FROM app.read_replay_checkpoints($1, $2::text[])";
const PACKAGE_ID = /^[a-z0-9][a-z0-9_-]{0,127}$/;

type Row = Record<string, unknown>;

/** ZD401: no open session (DAN-85). Anything else is rethrown. */
export function isUnauthenticated(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "ZD401");
}

/** The one row of app.read_replay_source, checked before it leaves this folder. */
export function sourceResult(
  rows: readonly Row[],
  work: { readonly id: string; readonly shownId: string },
): ReplaySourceResult {
  const malformed = { status: "unavailable", reason: "source_malformed" } as const;
  if (rows.length !== 1) return malformed;
  const row = rows[0] as Row;
  const outcome = row.outcome;
  const institutionId = row.institution_id;
  const packageId = row.evidence_package_id;
  const hashes = row.segment_hashes;
  if (outcome === "not_found") return { status: "not_found" };
  if (outcome === "unavailable") return { status: "unavailable", reason: "source_unavailable" };
  if (
    outcome !== "found" ||
    !isInstitutionId(institutionId) ||
    typeof packageId !== "string" ||
    !PACKAGE_ID.test(packageId) ||
    !Array.isArray(hashes) ||
    !hashes.every((hash) => isSha256Hex(hash))
  ) {
    return malformed;
  }
  const segmentHashes = [...(hashes as string[])];
  const last = segmentHashes.at(-1);
  return {
    status: "found",
    institutionId,
    evidencePackageId: packageId,
    head: last === undefined ? null : { segmentHash: last, segmentCount: segmentHashes.length },
    segmentHashes,
    documentId: work.id,
    withheld: work.shownId !== work.id,
  };
}

/** F4-EDI-R05-SRV (B1): one segment that resolved a conflict with an earlier base. */
export type ReplayResolutionMark = { segmentHash: string; conflictBaseRevision: number };

export type ReplayResolutionsResult =
  | { status: "found"; marks: readonly ReplayResolutionMark[] }
  | { status: "unauthenticated" }
  | { status: "unavailable"; reason: string };

/**
 * The resolutions of one record, bound to one session: the same viewers and
 * the same submission cut as the source. A refused or missing record has
 * none, so refusal looks like absence. The replay route reads it through
 * readReplayPage (B2).
 */
export type ReplayResolutionReader = {
  readResolutions(documentId: string): Promise<ReplayResolutionsResult>;
};

const RESOLUTIONS_SQL =
  "SELECT segment_hash, conflict_base_revision FROM app.read_replay_resolutions($1)";

/** The rows of app.read_replay_resolutions, checked before they leave this folder. */
export function resolutionsResult(rows: readonly Row[]): ReplayResolutionsResult {
  const marks: ReplayResolutionMark[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const hash = row.segment_hash;
    const base = Number(row.conflict_base_revision);
    if (
      !isSha256Hex(hash) ||
      seen.has(hash) ||
      (typeof row.conflict_base_revision !== "string" &&
        typeof row.conflict_base_revision !== "number") ||
      !Number.isSafeInteger(base) ||
      base < 0
    ) {
      return { status: "unavailable", reason: "resolutions_malformed" };
    }
    seen.add(hash);
    marks.push({ segmentHash: hash, conflictBaseRevision: base });
  }
  return { status: "found", marks };
}

/** The resolution reader of one session's token; the token is only presented, never a parameter. */
export function createReplayResolutionReader(
  withActor: WithActor,
  token: string,
): ReplayResolutionReader {
  return {
    async readResolutions(documentId) {
      let rows: Row[];
      try {
        rows = (
          await withWork(withActor, token, documentId, (tx, { id }) =>
            tx.query<Row>(RESOLUTIONS_SQL, [id]),
          )
        ).rows;
      } catch (error) {
        if (isUnauthenticated(error)) return { status: "unauthenticated" };
        throw error;
      }
      return resolutionsResult(rows);
    },
  };
}

/**
 * REPRO-SESIJE-SRV: one segment of the record, with the writing session the
 * client named in it and the whole UTC minute the server accepted it in.
 */
export type ReplaySegmentSession = {
  segmentHash: string;
  sessionId: string;
  acceptedAt: string;
  late: boolean;
};

export type ReplaySessionsResult =
  | { status: "found"; segments: readonly ReplaySegmentSession[] }
  | { status: "unauthenticated" }
  | { status: "unavailable"; reason: string };

/**
 * The sessions of one record, bound to one session: the same viewers and the
 * same submission cut as the source. A refused or missing record has none, so
 * refusal looks like absence. The replay route reads it through readReplayPage.
 */
export type ReplaySessionReader = {
  readSessions(documentId: string): Promise<ReplaySessionsResult>;
};

const SESSIONS_SQL =
  "SELECT segment_hash, session_id, accepted_at, received_offline FROM app.read_replay_sessions_with_arrivals($1)";
/** The one form of a receipt's acceptedAt: a whole UTC minute (20261028000000). */
const ACCEPTED_MINUTE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/;
// C0, DEL and C1, as the CHECK on evidence.segment.session_id.
const SESSION_CONTROL = /\p{Cc}/u;

const isSessionId = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length >= 1 &&
  value.length <= 256 &&
  value.trim() === value &&
  !SESSION_CONTROL.test(value);

/** Both replay queries return the session and minute. Only the ordinary replay reads arrivals. */
export function readSegmentSession(
  row: Row,
  seen: Set<string>,
): Omit<ReplaySegmentSession, "late"> | null {
  const hash = row.segment_hash;
  const sessionId = row.session_id;
  const acceptedAt = row.accepted_at;
  if (
    !isSha256Hex(hash) ||
    seen.has(hash) ||
    !isSessionId(sessionId) ||
    typeof acceptedAt !== "string" ||
    !ACCEPTED_MINUTE.test(acceptedAt) ||
    Number.isNaN(Date.parse(acceptedAt))
  ) {
    return null;
  }
  seen.add(hash);
  return { segmentHash: hash, sessionId, acceptedAt };
}

/** The rows of app.read_replay_sessions_with_arrivals, checked before they leave this folder. */
export function sessionsResult(rows: readonly Row[]): ReplaySessionsResult {
  const segments: ReplaySegmentSession[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const session = readSegmentSession(row, seen);
    const late = row.received_offline;
    if (session === null || typeof late !== "boolean") {
      return { status: "unavailable", reason: "sessions_malformed" };
    }
    segments.push({ ...session, late });
  }
  return { status: "found", segments };
}

/** The session reader of one session's token; the token is only presented, never a parameter. */
export function createReplaySessionReader(
  withActor: WithActor,
  token: string,
): ReplaySessionReader {
  return {
    async readSessions(documentId) {
      let rows: Row[];
      try {
        rows = (
          await withWork(withActor, token, documentId, (tx, { id }) =>
            tx.query<Row>(SESSIONS_SQL, [id]),
          )
        ).rows;
      } catch (error) {
        if (isUnauthenticated(error)) return { status: "unauthenticated" };
        throw error;
      }
      return sessionsResult(rows);
    },
  };
}

/**
 * SRV-PRIJEDLOG-DNEVNIK: one accepted teacher's suggestion the record holds
 * at a segment: the revision that segment committed is exactly the bound
 * application of the suggestion, and `beforeRevision` is the version
 * "before the suggestion". The author is named only by `authorRole`.
 */
export type ReplaySuggestionEvent = {
  segmentHash: string;
  suggestionId: string;
  authorRole: "teacher";
  anchor: {
    nodeId: string;
    quote: string;
    prefix: string;
    suffix: string;
    startHint: number;
    endHint: number;
  };
  revision: number;
  beforeRevision: number;
};

export type ReplaySuggestionsResult =
  | { status: "found"; events: readonly ReplaySuggestionEvent[] }
  | { status: "unauthenticated" }
  | { status: "unavailable"; reason: string };

/**
 * The accepted suggestions of one record, bound to one session: the same
 * viewers and the same submission cut as the source. A refused or missing
 * record has none, so refusal looks like absence. The replay route reads it
 * through readReplayPage.
 */
export type ReplaySuggestionReader = {
  readSuggestions(documentId: string): Promise<ReplaySuggestionsResult>;
};

const SUGGESTIONS_SQL = `SELECT segment_hash AS "segmentHash", suggestion_id::text AS "suggestionId",
  author_role AS "authorRole", anchor, revision, before_revision AS "beforeRevision"
  FROM app.read_replay_suggestions($1)`;
const SUGGESTION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A bigint column (node-postgres gives a string) as a safe non-negative integer, or undefined. */
function revisionOf(value: unknown): number | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : undefined;
}

/** The anchor exactly as collaboration.is_text_anchor stores it: six fields, no more. */
function anchorOf(value: unknown): ReplaySuggestionEvent["anchor"] | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const a = value as Record<string, unknown>;
  const { nodeId, quote, prefix, suffix, startHint, endHint } = a;
  if (
    Object.keys(a).length !== 6 ||
    typeof nodeId !== "string" ||
    typeof quote !== "string" ||
    typeof prefix !== "string" ||
    typeof suffix !== "string" ||
    !Number.isSafeInteger(startHint) ||
    !Number.isSafeInteger(endHint)
  ) {
    return undefined;
  }
  return {
    nodeId,
    quote,
    prefix,
    suffix,
    startHint: startHint as number,
    endHint: endHint as number,
  };
}

/** The rows of app.read_replay_suggestions, checked before they leave this folder. */
export function suggestionsResult(rows: readonly Row[]): ReplaySuggestionsResult {
  const malformed = { status: "unavailable", reason: "suggestions_malformed" } as const;
  const events: ReplaySuggestionEvent[] = [];
  const segments = new Set<string>();
  const suggestions = new Set<string>();
  for (const row of rows) {
    const hash = row.segmentHash;
    const id = row.suggestionId;
    const anchor = anchorOf(row.anchor);
    const revision = revisionOf(row.revision);
    const before = revisionOf(row.beforeRevision);
    if (
      !isSha256Hex(hash) ||
      segments.has(hash) ||
      typeof id !== "string" ||
      !SUGGESTION_ID.test(id) ||
      suggestions.has(id) ||
      row.authorRole !== "teacher" ||
      anchor === undefined ||
      revision === undefined ||
      revision < 1 ||
      before !== revision - 1
    ) {
      return malformed;
    }
    // One revision holds at most one application (its partial unique index).
    segments.add(hash);
    suggestions.add(id);
    events.push({
      segmentHash: hash,
      suggestionId: id,
      authorRole: "teacher",
      anchor,
      revision,
      beforeRevision: before,
    });
  }
  return { status: "found", events };
}

/** The suggestion reader of one session's token; the token is only presented, never a parameter. */
export function createReplaySuggestionReader(
  withActor: WithActor,
  token: string,
): ReplaySuggestionReader {
  return {
    async readSuggestions(documentId) {
      let rows: Row[];
      try {
        rows = (
          await withWork(withActor, token, documentId, (tx, { id }) =>
            tx.query<Row>(SUGGESTIONS_SQL, [id]),
          )
        ).rows;
      } catch (error) {
        if (isUnauthenticated(error)) return { status: "unauthenticated" };
        throw error;
      }
      return suggestionsResult(rows);
    },
  };
}

/** The source of one session's token; the token is only presented, never a parameter. */
export function createReplaySource(withActor: WithActor, token: string): ReplaySource {
  return {
    async readSource(documentId) {
      try {
        return await withWork(withActor, token, documentId, async (tx, work) =>
          sourceResult((await tx.query<Row>(SOURCE_SQL, [work.id])).rows, work),
        );
      } catch (error) {
        if (isUnauthenticated(error)) return { status: "unauthenticated" };
        throw error;
      }
    },
    async readCheckpoints(documentId, contentHashes) {
      let rows: Row[];
      try {
        rows = (
          await withWork(withActor, token, documentId, (tx, { id }) =>
            tx.query<Row>(CHECKPOINTS_SQL, [id, [...contentHashes]]),
          )
        ).rows;
      } catch (error) {
        if (isUnauthenticated(error)) return { status: "unauthenticated" };
        throw error;
      }
      const texts = new Map<string, string>();
      for (const row of rows) {
        const hash = row.content_hash;
        if (typeof hash !== "string" || typeof row.body !== "string" || texts.has(hash)) {
          return { status: "unavailable", reason: "checkpoints_malformed" };
        }
        texts.set(hash, row.body);
      }
      return { status: "found", texts };
    },
  };
}
