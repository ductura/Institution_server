// The port of the live view RPCs (contracts live.document.get and
// live.document.put). Port of the database part of Ductus
// src/server/collaboration/live-route.ts at 078c780 (the two statements,
// refusalFor and the checks of a row) in the form of the other ports: an
// outcome instead of a response, no SQLSTATE or message leaves it, nothing
// is logged here (Ductus logged a closed code), and it never throws. Who asks
// comes only from the session bound into withActor; the database decides
// access, and a teacher's read writes the access log inside read_live_state
// (PRODUCT §5 rule 17). Nothing here adds what the RPCs do not return.
import { createHash } from "node:crypto";

import { type DocumentSchemaVersion, readWorkVersion } from "./evidence-work-version.ts";
import type { ActorTransaction, WithActor } from "./with-actor.ts";
import { withWork } from "./work-ref/index.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;
const PUBLISH_SQL = "SELECT outcome, write_token FROM collaboration.publish_live_state($1, $2, $3)";
const READ_SQL = "SELECT outcome, content_hash, body FROM collaboration.read_live_state($1, $2)";

/** ZD401, ZD403 (read as a missing work, 404) and ZD422 by name, as Ductus refusalFor. */
type Refusal = { readonly status: "unauthenticated" | "not_found" | "invalid_document" };
type Unavailable = { readonly status: "unavailable"; readonly reason: string };

export type LivePublishOutcome =
  | { readonly status: "accepted" | "unchanged"; readonly token: string }
  /** The token is stale: the current one, null when nothing is published yet. */
  | { readonly status: "conflict"; readonly token: string | null }
  | Refusal
  | Unavailable;

export type LiveReadOutcome =
  | { readonly status: "empty" }
  /** The ETag sent is the state's (304); `submitted` marks the submitted revision. */
  | { readonly status: "not_modified"; readonly hash: string; readonly submitted: boolean }
  | {
      readonly status: "state";
      readonly hash: string;
      readonly bytes: Uint8Array;
      readonly submitted: boolean;
    }
  | Refusal
  | Unavailable;

type Snapshot = Extract<LiveReadOutcome, { status: "state" | "not_modified" }>;
export type TeacherLiveReadOutcome =
  | Exclude<LiveReadOutcome, Snapshot>
  | (Snapshot & { visibility: "shared"; revision: number })
  | (Snapshot & { visibility: "submitted"; revision: number; attempt: number });

export type LiveStates = {
  /**
   * `expected` is the last write token, or null for the first write
   * (If-None-Match: *). `schemaVersion` is the version of the checked document
   * in `text` (SRV-ED-SHEMA-V4-SPREMANJE, docs/contracts/document-schema-v4.md
   * §10): the live state of a work is kept at the version of its revision 0.
   */
  publish(
    token: string,
    documentId: string,
    expected: string | null,
    text: string,
    schemaVersion: DocumentSchemaVersion,
  ): Promise<LivePublishOutcome>;
  /** `known` is the hash of the ETag sent, or null. */
  readTeacher(
    token: string,
    documentId: string,
    known: string | null,
  ): Promise<TeacherLiveReadOutcome>;
  read(token: string, documentId: string, known: string | null): Promise<LiveReadOutcome>;
};

/** The code of a database error; a getter or Proxy that throws has none. */
function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

function refusalFor(thrown: unknown): Refusal | Unavailable {
  const code = codeOf(thrown);
  if (code === "ZD401") return { status: "unauthenticated" };
  if (code === "ZD403") return { status: "not_found" };
  if (code === "ZD422") return { status: "invalid_document" };
  return { status: "unavailable", reason: "database_error" };
}

type Row = Record<string, unknown>;
const MALFORMED: Unavailable = { status: "unavailable", reason: "row_malformed" };
const INVALID: Refusal = { status: "invalid_document" };

/**
 * SRV-ED-SHEMA-V4-SPREMANJE (document-schema-v4.md §10, "Prihvat uživo"):
 * whether a document of `schemaVersion` may be the live state of the work, read
 * in the publishing transaction. A work whose revision 0 the caller sees takes
 * only its own version (a work has one version from revision 0 to
 * submission). A work whose version the caller cannot read (not its own, or a
 * revision 0 that is no known one) takes only v1, as before this step, and the
 * database still decides who may publish; a later version is refused unwritten.
 */
async function versionAllowed(
  tx: ActorTransaction,
  documentId: string,
  schemaVersion: DocumentSchemaVersion,
): Promise<boolean> {
  const work = await readWorkVersion(tx, documentId, "text");
  return work === null ? schemaVersion === 1 : work.schemaVersion === schemaVersion;
}

/**
 * The read inside a transaction the caller has open, for a port that first has
 * to find the work in the same one. A refusal of the database is thrown.
 */
export async function readLiveState(
  tx: ActorTransaction,
  documentId: string,
  known: string | null,
): Promise<LiveReadOutcome> {
  const { rows } = await tx.query<Row>(READ_SQL, [documentId, known]);
  return liveStateOf(rows, known);
}

function liveStateOf(rows: readonly Row[], known: string | null): LiveReadOutcome {
  const row = rows.length === 1 ? rows[0] : undefined;
  const hash =
    typeof row?.content_hash === "string" && HASH.test(row.content_hash)
      ? row.content_hash
      : undefined;
  if (row?.outcome === "empty") return { status: "empty" };
  if (row?.outcome === "unchanged" && hash !== undefined && hash === known) {
    return { status: "not_modified", hash, submitted: false };
  }
  // After the submission the bytes are the submitted revision, never the live state.
  const submitted = row?.outcome === "submitted";
  if (submitted && row.body === null && hash !== undefined && hash === known) {
    return { status: "not_modified", hash, submitted: true };
  }
  if (
    (row?.outcome === "state" || submitted) &&
    hash !== undefined &&
    typeof row?.body === "string"
  ) {
    const bytes = Buffer.from(row.body, "utf8");
    // The database keeps the hash of these bytes; a row that disagrees is not served.
    if (createHash("sha256").update(bytes).digest("hex") === hash) {
      return { status: "state", hash, bytes: new Uint8Array(bytes), submitted };
    }
  }
  // The submitted text cannot be shown; the live state is never served in its place.
  if (row?.outcome === "unavailable")
    return { status: "unavailable", reason: "submitted_unavailable" };
  return MALFORMED;
}

export async function readTeacherLiveState(
  tx: ActorTransaction,
  documentId: string,
  known: string | null,
): Promise<TeacherLiveReadOutcome> {
  const { rows } = await tx.query<Row>(
    "SELECT outcome, content_hash, body, revision::text, attempt FROM collaboration.read_teacher_live_state($1, $2)",
    [documentId, known],
  );
  const row = rows.length === 1 ? rows[0] : undefined;
  const shared = row?.outcome === "shared";
  const result = liveStateOf(shared ? [{ ...row, outcome: "submitted" }] : rows, known);
  if (result.status !== "state" && result.status !== "not_modified") return result;
  const revision =
    typeof row?.revision === "string" && /^[1-9][0-9]*$/u.test(row.revision)
      ? Number(row.revision)
      : NaN;
  if (!result.submitted || !Number.isSafeInteger(revision)) return MALFORMED;
  if (shared)
    return row?.attempt === null
      ? { ...result, submitted: false, visibility: "shared", revision }
      : MALFORMED;
  const attempt = row?.attempt;
  return typeof attempt === "number" && Number.isSafeInteger(attempt) && attempt > 0
    ? { ...result, visibility: "submitted", revision, attempt }
    : MALFORMED;
}

export function createLiveStates(withActor: WithActor): LiveStates {
  return {
    async publish(token, documentId, expected, text, schemaVersion) {
      let rows: Row[] | null;
      try {
        rows = await withActor(token, async (tx) =>
          (await versionAllowed(tx, documentId, schemaVersion))
            ? (await tx.query<Row>(PUBLISH_SQL, [documentId, expected, text])).rows
            : null,
        );
      } catch (thrown) {
        return refusalFor(thrown);
      }
      if (rows === null) return INVALID;
      const row = rows.length === 1 ? rows[0] : undefined;
      const written =
        typeof row?.write_token === "string" && UUID.test(row.write_token)
          ? row.write_token
          : undefined;
      if (row?.outcome === "accepted" || row?.outcome === "unchanged") {
        if (written !== undefined) return { status: row.outcome, token: written };
      } else if (row?.outcome === "conflict") {
        // No row yet answers a token with conflict and no current token.
        if (written !== undefined || row.write_token === null) {
          return { status: "conflict", token: written ?? null };
        }
      }
      return MALFORMED;
    },

    async readTeacher(token, documentId, known) {
      try {
        return await withWork(withActor, token, documentId, (tx, { id }) =>
          readTeacherLiveState(tx, id, known),
        );
      } catch (thrown) {
        return refusalFor(thrown);
      }
    },
    async read(token, documentId, known) {
      try {
        return await withWork(withActor, token, documentId, (tx, { id }) =>
          readLiveState(tx, id, known),
        );
      } catch (thrown) {
        return refusalFor(thrown);
      }
    },
  };
}
