// The port of objections to a published assessment (NF-N-PRIGOVOR-SRV; migration
// 20261223210000): the student owner of a graded work objects to its latest published assessment
// within the faculty's period and reads the own objections; a teacher of the work lists them and
// answers once (answered, or corrected with a later publication of the same work); an
// administrator reads only the trail, never a text, student or work. Every write goes through an
// RPC, never the table, and the student, the teacher and the institution come only from the
// session. An objection changes nothing by itself (PRODUCT §11).
//
// The input is checked here before the database checks it again. Refusals are outcomes, never
// thrown: ZD401 unauthorized; ZD403 not_found for the student's and the teacher's routes (one
// answer for every refusal, C-23) but forbidden for the trail (not an administrator); ZD404
// not_found; ZD409 conflict (not the latest publication, an objection is open, or already
// answered); ZD410 not_open (the period has passed); ZD422 invalid_input. Anything else is thrown.
import type { ActorTransaction, WithActor } from "../index.ts";
import { shownStudentIds, shownWorkIds, withWork } from "../work-ref/index.ts";

const STATES = ["received", "answered", "corrected"] as const;
const TRAIL_ACTIONS = ["filed", "answered", "corrected"] as const;
/** The trail's page; the database gives one more row to tell there is a next page. */
const TRAIL_PAGE = 50;
const TEXT_MAX = 2000;

export type AssessmentObjectionState = (typeof STATES)[number];

/** What the student owner sees of an own objection. */
export type OwnAssessmentObjection = {
  readonly id: string;
  readonly publicationId: string;
  readonly criterionId: string | null;
  readonly nodeId: string | null;
  readonly text: string;
  readonly state: AssessmentObjectionState;
  readonly answer: string | null;
  readonly correctedPublicationId: string | null;
  readonly createdAt: string;
  readonly answeredAt: string | null;
};

/** What a teacher of the work sees of an objection. */
export type TeacherAssessmentObjectionRow = OwnAssessmentObjection & {
  readonly documentId: string;
  readonly studentId: string;
  readonly answeredBy: string | null;
};

/** The latest publication of the work and until when it may be objected to. */
export type AssessmentObjectionWindowRow = {
  readonly publicationId: string;
  readonly openUntil: string;
  /** Whether the period lasts, by the database's clock. */
  readonly open: boolean;
};

export type AssessmentObjectionTrailEvent = {
  readonly id: string;
  readonly objectionId: string;
  readonly assignmentId: string;
  readonly action: (typeof TRAIL_ACTIONS)[number];
  readonly occurredAt: string;
};

export type AssessmentObjectionInput = {
  readonly documentId: string;
  /** Lowercase. */
  readonly publicationId: string;
  readonly text: string;
  readonly criterionId: string | null;
  /** Lowercase, or null. */
  readonly nodeId: string | null;
};

export type AssessmentObjectionAnswerInput = {
  readonly assignmentId: string;
  readonly objectionId: string;
  readonly outcome: "answered" | "corrected";
  readonly text: string;
  /** Only for corrected; null for answered. */
  readonly correctedPublicationId: string | null;
};

type Refusal = { readonly status: "unauthorized" | "not_found" };
type Conflict = { readonly status: "conflict" };
type NotOpen = { readonly status: "not_open" };
type Invalid = { readonly status: "invalid_input" };
type Forbidden = { readonly status: "forbidden" };

export type OwnAssessmentObjectionsRead =
  | {
      readonly status: "read";
      readonly window: AssessmentObjectionWindowRow | null;
      readonly objections: OwnAssessmentObjection[];
    }
  | Refusal;
export type AssessmentObjectionFile =
  | { readonly status: "filed"; readonly objection: OwnAssessmentObjection }
  | Refusal
  | Conflict
  | NotOpen
  | Invalid;
export type TeacherAssessmentObjectionsRead =
  { readonly status: "read"; readonly objections: TeacherAssessmentObjectionRow[] } | Refusal;
export type AssessmentObjectionAnswer =
  | { readonly status: "answered"; readonly objection: TeacherAssessmentObjectionRow }
  | Refusal
  | Conflict
  | Invalid;
export type AssessmentObjectionTrailRead =
  | {
      readonly status: "read";
      readonly events: AssessmentObjectionTrailEvent[];
      readonly nextBefore: string | null;
    }
  | Refusal
  | Forbidden;

export type AssessmentObjections = ReturnType<typeof createAssessmentObjections>;

const OWN_FIELDS =
  'id, publication_id AS "publicationId", criterion_id AS "criterionId", node_id AS "nodeId", ' +
  'body, state, answer, corrected_publication_id AS "correctedPublicationId", ' +
  'created_at AS "createdAt", answered_at AS "answeredAt"';
const TEACHER_FIELDS =
  `${OWN_FIELDS}, document_id AS "documentId", student_id AS "studentId", ` +
  'answered_by AS "answeredBy"';
const FILE_SQL = `SELECT ${OWN_FIELDS}
  FROM collaboration.post_assessment_objection($1::text, $2::uuid, $3::text, $4::text, $5::uuid)`;
const OWN_SQL = `SELECT ${OWN_FIELDS} FROM collaboration.student_assessment_objections($1::text)
  ORDER BY created_at, id`;
// The database's clock decides whether the period lasts, as post_assessment_objection does.
const WINDOW_SQL = `SELECT publication_id AS "publicationId", open_until AS "openUntil",
  statement_timestamp() <= open_until AS open
  FROM collaboration.assessment_objection_window($1::text)`;
const TEACHER_SQL = `SELECT ${TEACHER_FIELDS}
  FROM collaboration.teacher_assessment_objections($1::uuid) ORDER BY created_at, id`;
const ANSWER_SQL = `SELECT ${TEACHER_FIELDS}
  FROM collaboration.answer_assessment_objection($1::uuid, $2::uuid, $3::text, $4::text, $5::uuid)`;
const TRAIL_SQL = `SELECT id, objection_id AS "objectionId", assignment_id AS "assignmentId", action,
  occurred_at AS "occurredAt" FROM institution.assessment_objection_trail($1::uuid)`;

const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const CRITERION_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/u;
const BIDI = /[\u202A-\u202E\u2066-\u2069]/u;

type Row = Record<string, unknown>;

const isId = (value: unknown): value is string =>
  typeof value === "string" && LOWER_UUID.test(value);
const oneOf =
  <T extends string>(values: readonly T[]) =>
  (value: unknown): value is T =>
    (values as readonly unknown[]).includes(value);
const isState = oneOf(STATES);
const isAction = oneOf(TRAIL_ACTIONS);

/** A work id as the database keeps it: 1 to 256 code points, trimmed, no control character. */
function isWorkId(value: unknown): value is string {
  if (typeof value !== "string" || value.trim() !== value) return false;
  const length = [...value].length;
  return length >= 1 && length <= 256 && !/\p{Cc}/u.test(value);
}

/** A comment body (collaboration.is_comment_body): the database checks it again. */
function isText(value: unknown): value is string {
  if (typeof value !== "string" || value.normalize("NFC") !== value) return false;
  const length = [...value].length;
  return (
    length >= 1 &&
    length <= TEXT_MAX &&
    /\S/u.test(value) &&
    !/\p{Cc}/u.test(value.replace(/[\n\t]/gu, "")) &&
    !BIDI.test(value)
  );
}

function instantOf(value: unknown): string {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw new Error("invalid assessment objection timestamp");
  }
  return value.toISOString();
}
const maybeInstant = (value: unknown) => (value === null ? null : instantOf(value));
const maybeId = (value: unknown): string | null => {
  if (value !== null && !isId(value)) throw new Error("invalid assessment objection row");
  return value;
};

function ownOf(row: Row): OwnAssessmentObjection {
  if (
    !isId(row.id) ||
    !isId(row.publicationId) ||
    !isState(row.state) ||
    typeof row.body !== "string" ||
    (row.criterionId !== null &&
      (typeof row.criterionId !== "string" || !CRITERION_ID.test(row.criterionId))) ||
    (row.answer !== null && typeof row.answer !== "string")
  ) {
    throw new Error("invalid assessment objection row");
  }
  const correctedPublicationId = maybeId(row.correctedPublicationId);
  const answeredAt = maybeInstant(row.answeredAt);
  // The state and the answer come together: received has none, corrected names the publication.
  if (
    (row.state === "received") !== (row.answer === null) ||
    (row.state === "received") !== (answeredAt === null) ||
    (row.state === "corrected") !== (correctedPublicationId !== null)
  ) {
    throw new Error("invalid assessment objection row");
  }
  return {
    id: row.id,
    publicationId: row.publicationId,
    criterionId: row.criterionId,
    nodeId: maybeId(row.nodeId),
    text: row.body,
    state: row.state,
    answer: row.answer,
    correctedPublicationId,
    createdAt: instantOf(row.createdAt),
    answeredAt,
  };
}

function teacherOf(row: Row): TeacherAssessmentObjectionRow {
  const own = ownOf(row);
  if (!isWorkId(row.documentId) || !isId(row.studentId)) {
    throw new Error("invalid assessment objection row");
  }
  const answeredBy = maybeId(row.answeredBy);
  if ((own.state === "received") !== (answeredBy === null)) {
    throw new Error("invalid assessment objection row");
  }
  return { ...own, documentId: row.documentId, studentId: row.studentId, answeredBy };
}

function windowOf(row: Row): AssessmentObjectionWindowRow {
  if (!isId(row.publicationId) || typeof row.open !== "boolean") {
    throw new Error("invalid assessment objection window");
  }
  return { publicationId: row.publicationId, openUntil: instantOf(row.openUntil), open: row.open };
}

function trailOf(row: Row): AssessmentObjectionTrailEvent {
  if (!isId(row.id) || !isId(row.objectionId) || !isId(row.assignmentId) || !isAction(row.action)) {
    throw new Error("invalid assessment objection trail row");
  }
  return {
    id: row.id,
    objectionId: row.objectionId,
    assignmentId: row.assignmentId,
    action: row.action,
    occurredAt: instantOf(row.occurredAt),
  };
}

function codeOf(error: unknown): unknown {
  try {
    return error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
  } catch {
    return undefined;
  }
}

type Outcome = Refusal | Conflict | NotOpen | Invalid | Forbidden;

/** The outcome of a refused RPC, or undefined for an error that is thrown on. */
function outcomeOf(error: unknown, zd403: "not_found" | "forbidden"): Outcome | undefined {
  const code = codeOf(error);
  if (code === "ZD401") return { status: "unauthorized" };
  if (code === "ZD403")
    return zd403 === "forbidden" ? { status: "forbidden" } : { status: "not_found" };
  if (code === "ZD404") return { status: "not_found" };
  if (code === "ZD409") return { status: "conflict" };
  if (code === "ZD410") return { status: "not_open" };
  if (code === "ZD422") return { status: "invalid_input" };
  return undefined;
}

/** Runs one transaction; a refusal it may give is an outcome, anything else is thrown. */
async function attempt<T, R extends { readonly status: string }>(
  run: () => Promise<T>,
  allowed: readonly R["status"][],
  zd403: "not_found" | "forbidden" = "not_found",
): Promise<T | R> {
  try {
    return await run();
  } catch (error) {
    const outcome = outcomeOf(error, zd403);
    if (outcome !== undefined && allowed.includes(outcome.status)) return outcome as R;
    throw error;
  }
}

const READ = ["unauthorized", "not_found"] as const;

/** Exactly one row of the RPC, confirmed inside the transaction (else it rolls back). */
function one<T>(rows: Row[], map: (row: Row) => T): T {
  if (rows.length !== 1 || rows[0] === undefined) {
    throw new Error("unconfirmed assessment objection");
  }
  return map(rows[0]);
}

/** The rows with the references that the caller may see (../work-ref). */
async function shown(
  tx: ActorTransaction,
  assignmentId: string,
  rows: readonly TeacherAssessmentObjectionRow[],
): Promise<TeacherAssessmentObjectionRow[]> {
  const works = await shownWorkIds(tx, [...new Set(rows.map((row) => row.documentId))]);
  const students = await shownStudentIds(tx, assignmentId, [
    ...new Set(rows.map((row) => row.studentId)),
  ]);
  return rows.map((row) => {
    const documentId = works.get(row.documentId);
    const studentId = students.get(row.studentId);
    if (documentId === undefined || studentId === undefined) {
      throw new Error("an assessment objection without a reference");
    }
    return { ...row, documentId, studentId };
  });
}

export function createAssessmentObjections(withActor: WithActor) {
  return {
    /** The window of the latest publication and the owner's own objections, in one transaction. */
    async readOwn(token: string, documentId: string): Promise<OwnAssessmentObjectionsRead> {
      if (!isWorkId(documentId)) return { status: "not_found" };
      return attempt<OwnAssessmentObjectionsRead, OwnAssessmentObjectionsRead>(
        () =>
          withWork(withActor, token, documentId, async (tx, { id }) => {
            const windows = (await tx.query<Row>(WINDOW_SQL, [id])).rows;
            if (windows.length > 1) throw new Error("unexpected assessment objection window");
            const { rows } = await tx.query<Row>(OWN_SQL, [id]);
            return {
              status: "read",
              window: windows[0] === undefined ? null : windowOf(windows[0]),
              objections: rows.map(ownOf),
            };
          }),
        READ,
      );
    },
    /** The student owner objects to the latest publication of the own graded work. */
    async file(token: string, input: AssessmentObjectionInput): Promise<AssessmentObjectionFile> {
      if (!isWorkId(input.documentId)) return { status: "not_found" };
      if (
        !isId(input.publicationId) ||
        !isText(input.text) ||
        (input.criterionId !== null && !CRITERION_ID.test(input.criterionId)) ||
        (input.nodeId !== null && !isId(input.nodeId))
      ) {
        return { status: "invalid_input" };
      }
      return attempt<AssessmentObjectionFile, AssessmentObjectionFile>(
        () =>
          withWork(withActor, token, input.documentId, async (tx, { id }) => {
            const { rows } = await tx.query<Row>(FILE_SQL, [
              id,
              input.publicationId,
              input.text,
              input.criterionId,
              input.nodeId,
            ]);
            const objection = one(rows, ownOf);
            if (
              objection.state !== "received" ||
              objection.publicationId !== input.publicationId ||
              objection.text !== input.text ||
              objection.criterionId !== input.criterionId ||
              objection.nodeId !== input.nodeId
            ) {
              throw new Error("unconfirmed assessment objection");
            }
            return { status: "filed", objection };
          }),
        [...READ, "conflict", "not_open", "invalid_input"],
      );
    },
    /** The objections of an assignment, oldest first, of the works the caller teaches. */
    async listForTeacher(
      token: string,
      assignmentId: string,
    ): Promise<TeacherAssessmentObjectionsRead> {
      if (!isId(assignmentId)) return { status: "not_found" };
      return attempt<TeacherAssessmentObjectionsRead, TeacherAssessmentObjectionsRead>(
        () =>
          withActor(token, async (tx) => {
            const { rows } = await tx.query<Row>(TEACHER_SQL, [assignmentId]);
            return {
              status: "read",
              objections: await shown(tx, assignmentId, rows.map(teacherOf)),
            };
          }),
        READ,
      );
    },
    /** A teacher of the work answers an objection once. */
    async answer(
      token: string,
      input: AssessmentObjectionAnswerInput,
    ): Promise<AssessmentObjectionAnswer> {
      if (!isId(input.assignmentId) || !isId(input.objectionId)) return { status: "not_found" };
      if (
        (input.outcome !== "answered" && input.outcome !== "corrected") ||
        !isText(input.text) ||
        (input.outcome === "corrected") !== (input.correctedPublicationId !== null) ||
        (input.correctedPublicationId !== null && !isId(input.correctedPublicationId))
      ) {
        return { status: "invalid_input" };
      }
      return attempt<AssessmentObjectionAnswer, AssessmentObjectionAnswer>(
        () =>
          withActor(token, async (tx) => {
            const { rows } = await tx.query<Row>(ANSWER_SQL, [
              input.assignmentId,
              input.objectionId,
              input.outcome,
              input.text,
              input.correctedPublicationId,
            ]);
            const objection = one(rows, teacherOf);
            if (
              objection.id !== input.objectionId ||
              objection.state !== input.outcome ||
              objection.answer !== input.text ||
              objection.correctedPublicationId !== input.correctedPublicationId
            ) {
              throw new Error("unconfirmed assessment objection answer");
            }
            const [answer] = await shown(tx, input.assignmentId, [objection]);
            return { status: "answered", objection: answer! };
          }),
        [...READ, "conflict", "invalid_input"],
      );
    },
    /** The institution's trail for its administrator, newest first, a page of 50. */
    async trail(token: string, before: string | null): Promise<AssessmentObjectionTrailRead> {
      if (before !== null && !isId(before)) return { status: "not_found" };
      return attempt<AssessmentObjectionTrailRead, AssessmentObjectionTrailRead>(
        () =>
          withActor(token, async (tx) => {
            const { rows } = await tx.query<Row>(TRAIL_SQL, [before]);
            if (rows.length > TRAIL_PAGE + 1) throw new Error("unexpected trail page");
            const events = rows.map(trailOf);
            const page = events.slice(0, TRAIL_PAGE);
            return {
              status: "read",
              events: page,
              nextBefore: events.length > TRAIL_PAGE ? (page.at(-1)?.id ?? null) : null,
            };
          }),
        [...READ, "forbidden"],
        "forbidden",
      );
    },
  };
}
