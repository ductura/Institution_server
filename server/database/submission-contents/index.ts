// TEH-54: migration 20270101001000. What each submission of a work was made of,
// fixed at the student's click: app.my_submission_contents for a student of the
// assignment, app.teacher_submission_contents for a reader of the work. A
// submission without a stored list has contents null: they are not known, and
// are never said to be empty. Who asks comes only from the session token; a
// refusal (ZD403) is not_found, the same as for an assignment that does not
// exist, and an id that is not a lowercase uuid is never sent. A row the port
// cannot vouch for throws, so the route answers 503.
import {
  SUBMISSION_ELEMENT_KINDS,
  submissionContentsSha256,
  type SubmissionElement,
} from "../../domain/index.ts";
import type { WithActor } from "../index.ts";
import { namesWithheld, withStudent } from "../work-ref/index.ts";

export type SubmissionContentsEntry = {
  readonly attempt: number;
  readonly revision: number;
  /** null: what this submission was made of is not known. */
  readonly contents: {
    readonly elements: readonly SubmissionElement[];
    readonly listSha256: string;
  } | null;
};
export type SubmissionContentsResult =
  | { readonly status: "read"; readonly submissions: readonly SubmissionContentsEntry[] }
  | { readonly status: "unauthorized" | "not_found" };

export type SubmissionContentsPort = {
  /** The caller's own submissions, withdrawn ones too; a team's for its current members. */
  read(token: string, assignmentId: string): Promise<SubmissionContentsResult>;
  /** One student's submissions that are not withdrawn; without file names while names are hidden. */
  readAsTeacher(
    token: string,
    assignmentId: string,
    studentId: string,
  ): Promise<SubmissionContentsResult>;
  /**
   * The list of one submission, for its receipt PDF: the caller's own, or with
   * `studentId` the one a teacher reads. Null when no list is stored or the
   * submission is not the reader's to see; an ended session or a failed read
   * throws, so a PDF never goes out quietly without its list.
   */
  elementsOf(
    token: string,
    assignmentId: string,
    submissionId: string,
    studentId?: string,
  ): Promise<readonly SubmissionElement[] | null>;
};

const COLUMNS =
  "submission_id::text AS submission_id, attempt, revision::text AS revision, elements";
const READ_SQL = `SELECT ${COLUMNS} FROM app.my_submission_contents($1::uuid)`;
const TEACHER_READ_SQL = `SELECT ${COLUMNS} FROM app.teacher_submission_contents($1::uuid, $2::uuid)`;
const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const SHA256 = /^[0-9a-f]{64}$/u;
const KINDS: readonly unknown[] = SUBMISSION_ELEMENT_KINDS;

type Row = { submission_id?: unknown; attempt?: unknown; revision?: unknown; elements?: unknown };

/** One stored element; throws on a value the port cannot vouch for. */
export function submissionElementOf(value: unknown): SubmissionElement {
  const { kind, name, version, sha256 } = (value ?? {}) as Record<string, unknown>;
  if (
    !KINDS.includes(kind) ||
    (kind === "picture" ? name !== null : typeof name !== "string" || name === "") ||
    !Number.isSafeInteger(version) ||
    (version as number) < 1 ||
    typeof sha256 !== "string" ||
    !SHA256.test(sha256)
  ) {
    throw new Error("Invalid submission contents response");
  }
  return { kind, name, version, sha256 } as SubmissionElement;
}

type StoredEntry = { readonly submissionId: unknown; readonly entry: SubmissionContentsEntry };

function entryOf(row: Row, withNames: boolean): SubmissionContentsEntry {
  const attempt = Number(row.attempt);
  const revision = Number(row.revision);
  if (
    !Number.isSafeInteger(attempt) ||
    attempt < 1 ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    (row.elements !== null && !Array.isArray(row.elements))
  ) {
    throw new Error("Invalid submission contents response");
  }
  if (row.elements === null) return { attempt, revision, contents: null };
  const elements = row.elements.map(submissionElementOf);
  return {
    attempt,
    revision,
    contents: {
      elements: withNames ? elements : elements.map((element) => ({ ...element, name: null })),
      listSha256: submissionContentsSha256(elements),
    },
  };
}

const entriesOf = (rows: readonly Row[], withNames: boolean): StoredEntry[] =>
  rows.map((row) => ({ submissionId: row.submission_id, entry: entryOf(row, withNames) }));

async function refusedRead<T>(
  run: () => Promise<T>,
): Promise<T | { readonly status: "unauthorized" | "not_found" }> {
  try {
    return await run();
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (code === "ZD401") return { status: "unauthorized" };
    if (code === "ZD403") return { status: "not_found" };
    throw error;
  }
}

type StoredResult =
  | { readonly status: "read"; readonly entries: readonly StoredEntry[] }
  | { readonly status: "unauthorized" | "not_found" };

const shown = (result: StoredResult): SubmissionContentsResult =>
  result.status === "read"
    ? { status: "read", submissions: result.entries.map(({ entry }) => entry) }
    : result;

export function createSubmissionContentsPort(withActor: WithActor): SubmissionContentsPort {
  const own = async (token: string, assignmentId: string): Promise<StoredResult> => {
    if (!LOWER_UUID.test(assignmentId)) return { status: "not_found" };
    return refusedRead(() =>
      withActor(token, async (tx) => {
        const { rows } = await tx.query<Row>(READ_SQL, [assignmentId]);
        return { status: "read" as const, entries: entriesOf(rows, true) };
      }),
    );
  };
  const ofStudent = async (
    token: string,
    assignmentId: string,
    studentId: string,
  ): Promise<StoredResult> => {
    if (!LOWER_UUID.test(assignmentId) || !LOWER_UUID.test(studentId)) {
      return { status: "not_found" };
    }
    return refusedRead(() =>
      withStudent(withActor, token, { assignmentId, ref: studentId }, async (tx, student) => {
        const { rows } = await tx.query<Row>(TEACHER_READ_SQL, [assignmentId, student.id]);
        // Read after the lists, so names hidden meanwhile are never given: a file name may name its student.
        const withNames = !(await namesWithheld(tx, assignmentId));
        return { status: "read" as const, entries: entriesOf(rows, withNames) };
      }),
    );
  };
  return {
    read: async (token, assignmentId) => shown(await own(token, assignmentId)),
    readAsTeacher: async (token, assignmentId, studentId) =>
      shown(await ofStudent(token, assignmentId, studentId)),
    async elementsOf(token, assignmentId, submissionId, studentId) {
      const result =
        studentId === undefined
          ? await own(token, assignmentId)
          : await ofStudent(token, assignmentId, studentId);
      if (result.status !== "read") {
        if (result.status === "unauthorized") throw new Error("submission_contents_unauthorized");
        return null;
      }
      const found = result.entries.find((stored) => stored.submissionId === submissionId);
      return found?.entry.contents?.elements ?? null;
    },
  };
}
