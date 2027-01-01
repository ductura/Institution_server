import { isInstitutionId } from "../domain/evidence/object-key.ts";
import type { InstitutionEvidencePayloadReader } from "../application/ports/evidence-reconstruction.ts";
import {
  readProcessSummary,
  type ProcessSummaryUnavailableReason,
} from "../projection/process-summary-reader.ts";
import { isDocumentId } from "../domain/collaboration/index.ts";
import { parseCitationStyle } from "../domain/citation/index.ts";
import fpzgCitation from "../domain/citation/fpzg/citation.json" with { type: "json" };
import {
  textBlocksOf,
  verifyVersionedDocumentSnapshot,
  type TextBlock,
  type VersionedDocument,
} from "../domain/document/index.ts";
import type {
  ProcessSummaryThresholds,
  ProcessSummaryV1,
} from "../domain/projection/process-summary.ts";
import { processSummaryLines } from "../domain/projection/process-summary-lines.ts";
import { compareHr } from "../domain/text/compare-hr.ts";
import { stepsNotReceivedResult } from "../database/replay-steps-not-received/index.ts";
import type { ActorTransaction, WithActor } from "../database/with-actor.ts";
import { checkMutationRequest, readBodyWithLimit } from "../http/fetch-mutation-request.ts";
import { workExportHr } from "../../locales/index.ts";

/**
 * B-11c (#757, DAN-308): the teacher's fast path through the works of one
 * assignment. One `app.fast_path_works` call inside withActor names the
 * students, the work at the revision the teacher's P-03 window holds and its
 * text, and logs the opening of each text (B-11b). Each record is projected
 * by the same reader as the process-summary route, from a source bound to
 * that row, so the summary is the one the student is shown (PRODUCT §5 rule
 * 5, D-80 point 6) and the text, head and segments are of one revision.
 *
 * A record that cannot be read takes nothing from the other students (R-203):
 * that work is named in `unreadable`, with its text and nothing of the record.
 * Every other failure is whole: a malformed row or text, storage that does not
 * answer or a head that does not match twice gives `unavailable`, never a
 * partial list. The log names closed codes only, never a name, a text or an id.
 */

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SQLSTATE = /^[0-9A-Z]{5}$/;
const PACKAGE_ID = /^[a-z0-9][a-z0-9_-]{0,127}$/;
const HASH = /^[0-9a-f]{64}$/;
const REVISION = /^[0-9]{1,19}$/;
const NAME_MAX = 255;
const MAX_BODY_BYTES = 1024;
const NO_STORE = { "cache-control": "no-store" };
const CITATION_RENDERING = {
  style: parseCitationStyle(fpzgCitation),
  orphanMark: "[?]",
  viaJoiner: workExportHr.citationViaJoiner,
  // The mark of the printed work, so the teacher reads the same citation in both.
  incompleteMark: workExportHr.incompleteSource,
  locatorWords: workExportHr.locatorWords,
};

// ANON-OCJENJIVANJE-SRV: while the assignment is graded anonymously
// (collaboration.anonymous_grading_hides, 20261226150000) the names are null, as for an
// account without a name pair, so every reader below already handles them.
// ARH-S8c-3c: the id of the student and of the work are the ones this teacher is shown, from the
// same statement as the names. `document_id` stays the server's own: it reads the record.
const SQL = `WITH listed AS MATERIALIZED (
  SELECT * FROM app.fast_path_works($1::uuid)
)
SELECT s.shown_id::text AS shown_student_id,
       CASE WHEN m.hidden THEN NULL ELSE w.given_name END AS given_name,
       CASE WHEN m.hidden THEN NULL ELSE w.family_name END AS family_name,
       w.document_id, d.shown_id AS shown_document_id, w.submitted, w.revision::text,
       w.evidence_package_id, w.head_segment_hash, w.segment_hashes, w.body,
       w.institution_id::text,
       (SELECT coalesce(json_agg(n), '[]'::json)
          FROM app.read_process_summary_steps_not_received(w.document_id, 'fast_path') n)
         AS steps_not_received
  FROM listed w
  CROSS JOIN (SELECT collaboration.anonymous_grading_hides($1::uuid) AS hidden) m
  LEFT JOIN collaboration.shown_student_refs(
         $1::uuid, ARRAY(SELECT l.student_id FROM listed l)) s ON s.student_id = w.student_id
  LEFT JOIN collaboration.shown_work_refs(
         ARRAY(SELECT l.document_id FROM listed l WHERE l.document_id IS NOT NULL)) d
         ON d.document_id = w.document_id`;

export type FastPathRecord = {
  pastesWithoutSource: number;
  blocks: TextBlock[];
  /** The same summary the student is shown (PRODUCT §5 rule 5). */
  summary: ProcessSummaryV1;
};

export type FastPathStudent = {
  id: string;
  /** Both null when the account has no name pair (#757 D1); never a stand-in. */
  givenName: string | null;
  surname: string | null;
  /**
   * The work the record and text are of, for opening it (#1284, DAN-479);
   * null exactly when there is no record (`notice_pending`). It comes from the
   * same row, so only a teacher of the assignment ever gets it (#757 inv. 4).
   */
  documentId: string | null;
  work: "notice_pending" | "writing" | "submitted";
  lastChangeAt: string | null;
  record: FastPathRecord | null;
};

/** A work whose record cannot be read (R-203): its text, and nothing that only the record says. */
export type FastPathUnreadable = Pick<FastPathStudent, "id" | "givenName" | "surname"> & {
  documentId: string;
  work: "writing" | "submitted";
  blocks: TextBlock[];
};

export type FastPathRead =
  | {
      kind: "ok";
      students: FastPathStudent[];
      /** Left out when every record was read. */
      unreadable?: FastPathUnreadable[];
    }
  | { kind: "unauthorized" | "unavailable" };

export type FastPathDeps = {
  /** Storage of every institution; bound to the institution the row names. */
  payloads: InstitutionEvidencePayloadReader;
  /** The process-summary route's thresholds, never a request field. */
  thresholds: ProcessSummaryThresholds;
  log?: (message: string, code: string) => void;
};

type Row = Record<string, unknown>;
type Attempt =
  | { status: "ok"; students: FastPathStudent[]; unreadable: FastPathUnreadable[]; codes: string[] }
  | { status: "retry" }
  | { status: "failed"; code: string };

/**
 * What the reader says about the bytes of one record. Storage that does not
 * answer, a configuration fault and a head that moved are not among them:
 * they say nothing about that student's record.
 */
const RECORD_FAULTS: ReadonlySet<ProcessSummaryUnavailableReason> = new Set([
  "payload_missing",
  "too_large",
  "invalid_segment",
  "predecessor_mismatch",
  "document_mismatch",
]);

function codeOf(error: unknown): string | undefined {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  return typeof code === "string" ? code : undefined;
}

function isName(value: unknown): value is string {
  // Code points, as the login claims and length() in the database count (F-149).
  return typeof value === "string" && value.length >= 1 && [...value].length <= NAME_MAX;
}

/** Named students by surname, given name and id; then the unnamed by id (#757 D1). */
export function compareStudents(
  a: Pick<FastPathStudent, "id" | "givenName" | "surname">,
  b: Pick<FastPathStudent, "id" | "givenName" | "surname">,
): number {
  const byId = a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  if (a.surname === null || b.surname === null) {
    if (a.surname !== b.surname) return a.surname === null ? 1 : -1;
    return byId;
  }
  return compareHr(a.surname, b.surname) || compareHr(a.givenName!, b.givenName!) || byId;
}

function fastPathTextBlocks(document: VersionedDocument): TextBlock[] {
  switch (document.schemaVersion) {
    case 1:
      return textBlocksOf(document);
    case 2:
      return textBlocksOf(document, CITATION_RENDERING);
    case 3:
      return textBlocksOf(document, CITATION_RENDERING);
    case 4:
      return textBlocksOf(document, CITATION_RENDERING);
    // ED-OGL-POPISI-SRV-2: v5 is read as v4 (document-schema-v5.md §8).
    case 5:
      return textBlocksOf(document, CITATION_RENDERING);
  }
}

async function studentOf(
  row: Row,
  deps: FastPathDeps,
): Promise<
  | FastPathStudent
  | { status: "unreadable"; code: string; entry: FastPathUnreadable }
  | Exclude<Attempt, { status: "ok" }>
> {
  const malformed = { status: "failed", code: "row_malformed" } as const;
  const {
    shown_student_id: id,
    given_name: givenName,
    family_name: surname,
    document_id: documentId,
    shown_document_id: shownDocumentId,
  } = row;
  if (typeof id !== "string" || !UUID.test(id)) return malformed;
  const named = isName(givenName) && isName(surname);
  if (!named && (givenName !== null || surname !== null)) return malformed;
  const person = { id, givenName: named ? givenName : null, surname: named ? surname : null };

  if (documentId === null) {
    const rest = [
      shownDocumentId,
      row.submitted,
      row.revision,
      row.evidence_package_id,
      row.head_segment_hash,
      row.segment_hashes,
      row.body,
    ];
    if (!rest.every((value) => value === null)) return malformed;
    return {
      ...person,
      documentId: null,
      work: "notice_pending",
      lastChangeAt: null,
      record: null,
    };
  }
  const {
    institution_id: institutionId,
    evidence_package_id: packageId,
    head_segment_hash: head,
  } = row;
  const hashes = row.segment_hashes;
  // The database names no package, head or segment of a record that cannot be read.
  const withheld = packageId === null && head === null && hashes === null;
  const stated = row.steps_not_received;
  if (
    !isDocumentId(documentId) ||
    !isDocumentId(shownDocumentId) ||
    typeof row.submitted !== "boolean" ||
    typeof row.revision !== "string" ||
    !REVISION.test(row.revision) ||
    !isInstitutionId(institutionId) ||
    !Array.isArray(stated) ||
    typeof row.body !== "string"
  ) {
    return malformed;
  }
  const work = row.submitted ? ("submitted" as const) : ("writing" as const);
  const body = new TextEncoder().encode(row.body);
  const unreadable = (code: string, document: VersionedDocument) => ({
    status: "unreadable" as const,
    code,
    entry: {
      ...person,
      documentId: shownDocumentId,
      work,
      blocks: fastPathTextBlocks(document),
    },
  });
  if (withheld) {
    const text = await verifyVersionedDocumentSnapshot(body);
    if (!text.ok) return { status: "failed", code: "text_malformed" };
    return unreadable("record_withheld", text.document);
  }
  if (
    typeof packageId !== "string" ||
    !PACKAGE_ID.test(packageId) ||
    !(head === null || (typeof head === "string" && HASH.test(head))) ||
    !Array.isArray(hashes) ||
    !hashes.every((hash) => typeof hash === "string" && HASH.test(hash))
  ) {
    return malformed;
  }
  const segmentHashes = [...(hashes as string[])];
  // The listing must end at the row's head: otherwise text and record could
  // be of two revisions, so the read is tried once more (#757 invariant 2).
  if ((segmentHashes.at(-1) ?? null) !== head) return { status: "retry" };

  const text = await verifyVersionedDocumentSnapshot(body);
  if (!text.ok) return { status: "failed", code: "text_malformed" };

  const read = await readProcessSummary(
    {
      source: {
        readSource: async () => ({
          status: "found",
          institutionId,
          evidencePackageId: packageId,
          head: head === null ? null : { segmentHash: head, segmentCount: segmentHashes.length },
          segmentHashes,
          documentId,
        }),
      },
      payloads: deps.payloads,
      // OS-2: read with the row, in its transaction; the rows are checked here.
      stepsNotReceived: { readStepsNotReceived: async () => stepsNotReceivedResult(stated) },
      thresholds: deps.thresholds,
    },
    documentId,
  );
  if (read.status !== "ok") {
    if (read.status === "unavailable" && read.reason === "head_mismatch")
      return { status: "retry" };
    if (read.status === "unavailable" && RECORD_FAULTS.has(read.reason))
      return unreadable(read.reason, text.document);
    return {
      status: "failed",
      code: read.status === "unavailable" ? read.reason : "record_unreadable",
    };
  }
  // The JCS text the student route returns, read back: the same summary.
  const summary = JSON.parse(read.body) as ProcessSummaryV1;
  const lines = processSummaryLines(summary);
  return {
    ...person,
    documentId: shownDocumentId,
    work,
    lastChangeAt: lines.lastChangeAt,
    record: {
      pastesWithoutSource: lines.pastesWithoutSource,
      blocks: fastPathTextBlocks(text.document),
      summary,
    },
  };
}

async function rowsOf(tx: ActorTransaction, assignmentId: string): Promise<Row[]> {
  return (await tx.query<Row>(SQL, [assignmentId])).rows;
}

/**
 * Checks the rows after their transaction has closed: the reads from storage
 * can take longer than the pool's idle-in-transaction limit (#780, Codex P2).
 * Each row carries its own head and listing, so nothing here needs the
 * transaction; a row that moved on is caught as `retry` as before.
 */
async function attempt(rows: readonly Row[], deps: FastPathDeps): Promise<Attempt> {
  const students: FastPathStudent[] = [];
  const unreadable: FastPathUnreadable[] = [];
  const codes: string[] = [];
  for (const row of rows) {
    const student = await studentOf(row, deps);
    if (!("status" in student)) students.push(student);
    else if (student.status === "unreadable") {
      unreadable.push(student.entry);
      codes.push(student.code);
    } else return student;
  }
  return {
    status: "ok",
    students: students.sort(compareStudents),
    unreadable: unreadable.sort(compareStudents),
    codes,
  };
}

export async function readFastPath(
  sessionToken: string | undefined,
  assignmentId: string,
  withActor: WithActor,
  deps: FastPathDeps,
): Promise<FastPathRead> {
  const log = deps.log ?? ((message, code) => console.error(message, code));
  if (sessionToken === undefined || !TOKEN.test(sessionToken)) return { kind: "unauthorized" };
  // A malformed id names no assignment: the same empty list as any other.
  if (!UUID.test(assignmentId)) return { kind: "ok", students: [] };
  for (let tries = 0; tries < 2; tries += 1) {
    let outcome: Attempt;
    try {
      const rows = await withActor(sessionToken, (tx) => rowsOf(tx, assignmentId));
      outcome = await attempt(rows, deps);
    } catch (error) {
      const code = codeOf(error);
      if (code === "ZD401") return { kind: "unauthorized" };
      log("fast path read failed", code !== undefined && SQLSTATE.test(code) ? code : "unknown");
      return { kind: "unavailable" };
    }
    if (outcome.status === "ok") {
      for (const code of outcome.codes) log("fast path record unreadable", code);
      const { students, unreadable } = outcome;
      return { kind: "ok", students, ...(unreadable.length > 0 ? { unreadable } : {}) };
    }
    if (outcome.status === "failed") {
      log("fast path read failed", outcome.code);
      return { kind: "unavailable" };
    }
  }
  log("fast path read failed", "head_mismatch");
  return { kind: "unavailable" };
}

export type FastPathRouteDeps = {
  withActor: WithActor;
  payloads: InstitutionEvidencePayloadReader;
  thresholds: ProcessSummaryThresholds | null;
  expectedOrigin: string;
  sessionToken?: string | undefined;
  log?: (message: string, code: string) => void;
};

function refuse(status: number, error: string): Response {
  return Response.json({ error }, { status, headers: NO_STORE });
}

/**
 * `POST /api/teacher/fast-path` (#757 D4): the same origin, media type and
 * body checks as the process-summary route. The body is exactly
 * `{assignmentId}`; who reads comes only from the session cookie. An
 * assignment the reader does not teach, or that does not exist, is the same
 * empty list, never 403 or 404.
 */
export async function handleFastPathRequest(
  request: Request,
  deps: FastPathRouteDeps,
): Promise<Response> {
  const log = deps.log ?? ((message, code) => console.error(message, code));
  let allowed;
  try {
    allowed = checkMutationRequest(request, deps.expectedOrigin);
  } catch {
    return refuse(503, "unavailable");
  }
  if (!allowed.ok) return refuse(allowed.status, allowed.reason);
  if (!deps.sessionToken || !TOKEN.test(deps.sessionToken)) return refuse(401, "unauthorized");
  if (
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json"
  ) {
    return refuse(415, "unsupported_media_type");
  }
  const raw = await readBodyWithLimit(request, MAX_BODY_BYTES, 5_000);
  if (!raw.ok) return refuse(raw.status, raw.reason);
  let input: unknown;
  try {
    input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw.bytes));
  } catch {
    return refuse(400, "invalid_json");
  }
  // Exactly one key: a role, a window or a student in the body is refused, never read.
  const assignmentId =
    input && typeof input === "object" && !Array.isArray(input) && Object.keys(input).length === 1
      ? (input as { assignmentId?: unknown }).assignmentId
      : undefined;
  if (typeof assignmentId !== "string" || !UUID.test(assignmentId.toLowerCase())) {
    return refuse(422, "invalid_input");
  }
  if (deps.thresholds === null) {
    log("fast path read failed", "thresholds_invalid");
    return refuse(503, "unavailable");
  }

  const read = await readFastPath(deps.sessionToken, assignmentId.toLowerCase(), deps.withActor, {
    payloads: deps.payloads,
    thresholds: deps.thresholds,
    log,
  });
  switch (read.kind) {
    case "ok":
      return Response.json(read, { status: 200, headers: NO_STORE });
    case "unauthorized":
      return refuse(401, "unauthorized");
    default:
      return refuse(503, "unavailable");
  }
}
