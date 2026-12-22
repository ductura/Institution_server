import { isInstitutionId } from "../domain/evidence/object-key.ts";
import type { InstitutionEvidencePayloadReader } from "../application/ports/evidence-reconstruction.ts";
import { readProcessSummary } from "../projection/process-summary-reader.ts";
import { isDocumentId } from "../domain/collaboration/index.ts";
import { parseCitationStyle } from "../domain/citation/index.ts";
import fpzgCitation from "../domain/citation/fpzg/citation.json" with { type: "json" };
import {
  textBlocksOf,
  verifyVersionedDocumentSnapshot,
  type TextBlock,
  type VersionedDocument,
} from "../domain/document/index.ts";
import {
  PROCESS_SUMMARY_FORMAT_V1,
  type ProcessSummaryThresholds,
  type ProcessSummaryV1,
} from "../domain/projection/process-summary.ts";
import { processSummaryLines } from "../domain/projection/process-summary-lines.ts";
import { compareHr } from "../domain/text/compare-hr.ts";
import type { ActorTransaction, WithActor } from "../database/with-actor.ts";
import { verifyWorkSnapshot } from "../evidence/work-snapshot.ts";
import { STORAGE_OBJECT_CORRUPT } from "../external/storage/index.ts";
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
 * A slides or spreadsheet work has no text and no process summary here, so it
 * is never projected. The two majors of the route say the rest differently:
 *
 * - The first (`readFastPath`) has a closed shape without a place for the kind
 *   of a work, so such a work carries one system notice in place of its text.
 *   Every failure is whole: a malformed row, an unreadable record or a head
 *   that does not match twice gives `unavailable`, never a partial list.
 * - The second (`readFastPathSecond`) names the kind and the state of every
 *   record, and one damaged work is `unreadable` in its own row. Only a passing
 *   fault of the database or the storage, or a row that cannot name its
 *   student or work, gives `unavailable`.
 *
 * The log names closed codes only, never a name, a text or an id.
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
};

// ANON-OCJENJIVANJE-SRV: while the assignment is graded anonymously
// (collaboration.anonymous_grading_hides, 20261226150000) the names are null, as for an
// account without a name pair, so every reader below already handles them.
const SQL =
  "SELECT w.student_id::text, " +
  "CASE WHEN m.hidden THEN NULL ELSE w.given_name END AS given_name, " +
  "CASE WHEN m.hidden THEN NULL ELSE w.family_name END AS family_name, " +
  "w.document_id, w.submitted, w.revision::text, " +
  "w.evidence_package_id, w.head_segment_hash, w.segment_hashes, w.body, w.institution_id::text " +
  "FROM app.fast_path_works($1::uuid) w " +
  "CROSS JOIN (SELECT collaboration.anonymous_grading_hides($1::uuid) AS hidden) m";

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

export type FastPathRead =
  { kind: "ok"; students: FastPathStudent[] } | { kind: "unauthorized" | "unavailable" };

type Person = Pick<FastPathStudent, "id" | "givenName" | "surname">;
type StartedWork = "writing" | "submitted";
/** A kind of work whose text and process summary are not made here. */
type OtherWorkKind = "slides" | "spreadsheet";

/** A student of the second major; `recordState` alone says what the nulls mean. */
export type FastPathSecondStudent = Person &
  (
    | {
        documentId: null;
        work: "notice_pending";
        workKind: null;
        lastChangeAt: null;
        record: null;
        recordState: "none";
      }
    | {
        documentId: string;
        work: StartedWork;
        workKind: "text";
        lastChangeAt: string | null;
        record: FastPathRecord;
        recordState: "ready";
      }
    | {
        documentId: string;
        work: StartedWork;
        workKind: OtherWorkKind;
        lastChangeAt: null;
        record: { pastesWithoutSource: null; blocks: null; summary: null };
        recordState: "not_calculated";
      }
    | {
        documentId: string;
        work: StartedWork;
        /** Null when the damage hides the kind too. */
        workKind: "text" | OtherWorkKind | null;
        lastChangeAt: null;
        record: null;
        recordState: "unreadable";
      }
  );

export type FastPathSecondRead =
  { kind: "ok"; students: FastPathSecondStudent[] } | { kind: "unauthorized" | "unavailable" };

export type FastPathDeps = {
  /** Storage of every institution; bound to the institution the row names. */
  payloads: InstitutionEvidencePayloadReader;
  /** The process-summary route's thresholds, never a request field. */
  thresholds: ProcessSummaryThresholds;
  log?: (message: string, code: string) => void;
};

type Row = Record<string, unknown>;

type StartedRead = { person: Person; documentId: string; work: StartedWork };
/** What one row holds, before either major gives it its shape. */
type WorkRead =
  | { status: "none"; person: Person }
  | (StartedRead & { status: "ready"; lastChangeAt: string | null; record: FastPathRecord })
  | (StartedRead & { status: "not_calculated"; workKind: OtherWorkKind })
  /** This work is damaged and a later read finds it the same. */
  | (StartedRead & { status: "damaged"; workKind: "text" | null; code: string })
  /** Head and listing are of two revisions: read once more before it is damage. */
  | (StartedRead & { status: "moved"; workKind: "text" })
  /** Not about this work alone: a passing fault, or a row without a student or work. */
  | { status: "failed"; code: string };

type Failure = { status: "retry" } | { status: "failed"; code: string };
type Shaped<Student> = { status: "ok"; student: Student; unreadable?: string } | Failure;
type Shape<Student> = (read: WorkRead, lastTry: boolean, deps: FastPathDeps) => Shaped<Student>;
type Attempt<Student> = { status: "ok"; students: Student[]; unreadable: string[] } | Failure;

/** Reasons of the storage, not of the work: the next read may succeed. */
const PASSING_REASONS: ReadonlySet<string> = new Set(["payload_unavailable", "source_unavailable"]);

/**
 * The same storage, and whether it answered with bytes that are not the
 * object. The summary's reader gives every fault of the storage one reason;
 * these bytes stay the same at the next read, so they are damage of this work.
 */
function notingCorrupt(payloads: InstitutionEvidencePayloadReader) {
  let corrupt = false;
  const reader: InstitutionEvidencePayloadReader = {
    readImmutable: async (input) => {
      const read = await payloads.readImmutable(input);
      if (read.status === "unavailable" && read.reason === STORAGE_OBJECT_CORRUPT) corrupt = true;
      return read;
    },
  };
  return { reader, sawCorrupt: () => corrupt };
}

function codeOf(error: unknown): string | undefined {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  return typeof code === "string" ? code : undefined;
}

function isName(value: unknown): value is string {
  // Code points, as the login claims and length() in the database count (F-149).
  return typeof value === "string" && value.length >= 1 && [...value].length <= NAME_MAX;
}

/** Named students by surname, given name and id; then the unnamed by id (#757 D1). */
export function compareStudents(a: Person, b: Person): number {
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

async function readWork(row: Row, deps: FastPathDeps): Promise<WorkRead> {
  const malformed = { status: "failed", code: "row_malformed" } as const;
  const {
    student_id: id,
    given_name: givenName,
    family_name: surname,
    document_id: documentId,
  } = row;
  if (typeof id !== "string" || !UUID.test(id)) return malformed;
  const named = isName(givenName) && isName(surname);
  if (!named && (givenName !== null || surname !== null)) return malformed;
  const person = { id, givenName: named ? givenName : null, surname: named ? surname : null };

  if (documentId === null) {
    const rest = [
      row.submitted,
      row.revision,
      row.evidence_package_id,
      row.head_segment_hash,
      row.segment_hashes,
      row.body,
    ];
    if (!rest.every((value) => value === null)) return malformed;
    return { status: "none", person };
  }
  if (!isDocumentId(documentId) || typeof row.submitted !== "boolean") return malformed;
  const started: StartedRead = {
    person,
    documentId,
    work: row.submitted ? "submitted" : "writing",
  };
  const {
    institution_id: institutionId,
    evidence_package_id: packageId,
    head_segment_hash: head,
  } = row;
  const hashes = row.segment_hashes;
  if (
    typeof row.revision !== "string" ||
    !REVISION.test(row.revision) ||
    !isInstitutionId(institutionId) ||
    typeof packageId !== "string" ||
    !PACKAGE_ID.test(packageId) ||
    !(head === null || (typeof head === "string" && HASH.test(head))) ||
    !Array.isArray(hashes) ||
    !hashes.every((hash) => typeof hash === "string" && HASH.test(hash)) ||
    typeof row.body !== "string"
  ) {
    return { status: "damaged", ...started, workKind: null, code: "row_malformed" };
  }
  const body = new TextEncoder().encode(row.body);
  const text = await verifyVersionedDocumentSnapshot(body);
  if (!text.ok) {
    const other = await verifyWorkSnapshot(body);
    // Nothing below is read for these kinds: the text, head and summary are of a text.
    return other.ok && other.kind !== "text"
      ? { status: "not_calculated", ...started, workKind: other.kind }
      : { status: "damaged", ...started, workKind: null, code: "text_malformed" };
  }

  const segmentHashes = [...(hashes as string[])];
  // The listing must end at the row's head: otherwise text and record could
  // be of two revisions, so the read is tried once more (#757 invariant 2).
  if ((segmentHashes.at(-1) ?? null) !== head)
    return { status: "moved", ...started, workKind: "text" };

  const storage = notingCorrupt(deps.payloads);
  const read = await readProcessSummary(
    {
      source: {
        readSource: async () => ({
          status: "found",
          institutionId,
          evidencePackageId: packageId,
          head: head === null ? null : { segmentHash: head, segmentCount: segmentHashes.length },
          segmentHashes,
        }),
      },
      payloads: storage.reader,
      thresholds: deps.thresholds,
    },
    documentId,
  );
  if (read.status !== "ok") {
    const code = read.status === "unavailable" ? read.reason : "record_unreadable";
    if (storage.sawCorrupt()) {
      return { status: "damaged", ...started, workKind: "text", code: STORAGE_OBJECT_CORRUPT };
    }
    if (code === "head_mismatch") return { status: "moved", ...started, workKind: "text" };
    if (PASSING_REASONS.has(code)) return { status: "failed", code };
    return { status: "damaged", ...started, workKind: "text", code };
  }
  // The JCS text the student route returns, read back: the same summary.
  const summary = JSON.parse(read.body) as ProcessSummaryV1;
  const lines = processSummaryLines(summary);
  return {
    status: "ready",
    ...started,
    lastChangeAt: lines.lastChangeAt,
    record: {
      pastesWithoutSource: lines.pastesWithoutSource,
      blocks: fastPathTextBlocks(text.document),
      summary,
    },
  };
}

/** A complete summary with nothing in it, for a work whose summary is not made. */
function emptySummary(thresholds: ProcessSummaryThresholds): ProcessSummaryV1 {
  return {
    summaryFormat: PROCESS_SUMMARY_FORMAT_V1,
    sessions: {
      evidenceKind: "observed",
      breakAboveMinutes: thresholds.sessionBreakAboveMinutes,
      count: 0,
      items: [],
    },
    pastes: {
      evidenceKind: "observed",
      listedAboveCharacters: thresholds.pasteListedAboveCharacters,
      listed: [],
      smallerCount: 0,
    },
    gaps: { evidenceKind: "observed", items: [] },
    recordState: "complete",
  };
}

/**
 * The first major. Its closed shape has no kind and no null number, so a
 * slides or spreadsheet work is a paragraph that says the zeros and the empty
 * summary beside it were not calculated. Any damage fails the whole list.
 */
const firstStudent: Shape<FastPathStudent> = (read, _lastTry, deps) => {
  switch (read.status) {
    case "none":
      return {
        status: "ok",
        student: {
          ...read.person,
          documentId: null,
          work: "notice_pending",
          lastChangeAt: null,
          record: null,
        },
      };
    case "ready":
    case "not_calculated":
      return {
        status: "ok",
        student: {
          ...read.person,
          documentId: read.documentId,
          work: read.work,
          lastChangeAt: read.status === "ready" ? read.lastChangeAt : null,
          record:
            read.status === "ready"
              ? read.record
              : {
                  pastesWithoutSource: 0,
                  blocks: [{ kind: "paragraph", text: workExportHr.fastPathNotice[read.workKind] }],
                  summary: emptySummary(deps.thresholds),
                },
        },
      };
    case "moved":
      return { status: "retry" };
    default:
      return { status: "failed", code: read.code };
  }
};

/** The second major: a damaged work is its own `unreadable` row, never the whole list. */
const secondStudent: Shape<FastPathSecondStudent> = (read, lastTry) => {
  if (read.status === "failed") return read;
  if (read.status === "none") {
    return {
      status: "ok",
      student: {
        ...read.person,
        documentId: null,
        work: "notice_pending",
        workKind: null,
        lastChangeAt: null,
        record: null,
        recordState: "none",
      },
    };
  }
  const started = { ...read.person, documentId: read.documentId, work: read.work };
  switch (read.status) {
    case "ready":
      return {
        status: "ok",
        student: {
          ...started,
          workKind: "text",
          lastChangeAt: read.lastChangeAt,
          record: read.record,
          recordState: "ready",
        },
      };
    case "not_calculated":
      return {
        status: "ok",
        student: {
          ...started,
          workKind: read.workKind,
          lastChangeAt: null,
          record: { pastesWithoutSource: null, blocks: null, summary: null },
          recordState: "not_calculated",
        },
      };
    default:
      if (read.status === "moved" && !lastTry) return { status: "retry" };
      return {
        status: "ok",
        student: {
          ...started,
          workKind: read.workKind,
          lastChangeAt: null,
          record: null,
          recordState: "unreadable",
        },
        unreadable: read.status === "moved" ? "head_mismatch" : read.code,
      };
  }
};

async function rowsOf(tx: ActorTransaction, assignmentId: string): Promise<Row[]> {
  return (await tx.query<Row>(SQL, [assignmentId])).rows;
}

/**
 * Checks the rows after their transaction has closed: the reads from storage
 * can take longer than the pool's idle-in-transaction limit (#780, Codex P2).
 * Each row carries its own head and listing, so nothing here needs the
 * transaction; a row that moved on is caught as `retry` as before.
 */
async function attempt<Student extends Person>(
  rows: readonly Row[],
  lastTry: boolean,
  shape: Shape<Student>,
  deps: FastPathDeps,
): Promise<Attempt<Student>> {
  const students: Student[] = [];
  const unreadable: string[] = [];
  for (const row of rows) {
    const shaped = shape(await readWork(row, deps), lastTry, deps);
    if (shaped.status !== "ok") return shaped;
    students.push(shaped.student);
    if (shaped.unreadable !== undefined) unreadable.push(shaped.unreadable);
  }
  return { status: "ok", students: students.sort(compareStudents), unreadable };
}

async function readStudents<Student extends Person>(
  sessionToken: string | undefined,
  assignmentId: string,
  withActor: WithActor,
  shape: Shape<Student>,
  deps: FastPathDeps,
): Promise<{ kind: "ok"; students: Student[] } | { kind: "unauthorized" | "unavailable" }> {
  const log = deps.log ?? ((message, code) => console.error(message, code));
  if (sessionToken === undefined || !TOKEN.test(sessionToken)) return { kind: "unauthorized" };
  // A malformed id names no assignment: the same empty list as any other.
  if (!UUID.test(assignmentId)) return { kind: "ok", students: [] };
  for (let tries = 0; tries < 2; tries += 1) {
    let outcome: Attempt<Student>;
    try {
      const rows = await withActor(sessionToken, (tx) => rowsOf(tx, assignmentId));
      outcome = await attempt(rows, tries === 1, shape, deps);
    } catch (error) {
      const code = codeOf(error);
      if (code === "ZD401") return { kind: "unauthorized" };
      log("fast path read failed", code !== undefined && SQLSTATE.test(code) ? code : "unknown");
      return { kind: "unavailable" };
    }
    if (outcome.status === "ok") {
      // One line per unreadable work, written once the answer is final.
      for (const code of outcome.unreadable) log("fast path work unreadable", code);
      return { kind: "ok", students: outcome.students };
    }
    if (outcome.status === "failed") {
      log("fast path read failed", outcome.code);
      return { kind: "unavailable" };
    }
  }
  log("fast path read failed", "head_mismatch");
  return { kind: "unavailable" };
}

export function readFastPath(
  sessionToken: string | undefined,
  assignmentId: string,
  withActor: WithActor,
  deps: FastPathDeps,
): Promise<FastPathRead> {
  return readStudents(sessionToken, assignmentId, withActor, firstStudent, deps);
}

/** The same read, access and order as `readFastPath`, in the shape of the second major. */
export function readFastPathSecond(
  sessionToken: string | undefined,
  assignmentId: string,
  withActor: WithActor,
  deps: FastPathDeps,
): Promise<FastPathSecondRead> {
  return readStudents(sessionToken, assignmentId, withActor, secondStudent, deps);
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
