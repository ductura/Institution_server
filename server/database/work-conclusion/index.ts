// SRV-PREDANO-4 (Ductus#2071): the database port of the mentor's closing review
// of a submitted work (20261223570000). Each call is one withActor transaction
// over one RPC of schema collaboration; the RPCs decide who may (a teacher of the
// work for the draft and the publication, only the author reads a draft, and the
// student owner for the latest publication). The answer is a closed status, never
// a database message or SQLSTATE: ZD401 is unauthenticated, ZD403 not_found (one
// answer for "not yours", "not there" and "no relation", C-23), ZD409 conflict,
// ZD422 invalid, anything else unavailable. A row of an unexpected shape is
// unavailable too. No grade is read or written here.
// The work is first named by the reference of the request (../work-ref).
import type { ActorTransaction, WithActor } from "../index.ts";
import { holdShownSubmission } from "../shown-submission/index.ts";
import { resolveSubmissionRef, withWork } from "../work-ref/index.ts";

export type WorkConclusionDraft = { readonly text: string; readonly updatedAt: string };
export type WorkConclusionPublished = { readonly text: string; readonly publishedAt: string };
/** The teacher's view: the own draft and the latest publication of the work. */
export type TeacherWorkConclusion = {
  readonly draft: WorkConclusionDraft | null;
  readonly published: WorkConclusionPublished | null;
};

/** SRV-PREDANO-6: a draft with its revision (optimistic locking). */
export type WorkConclusionLockedDraft = {
  readonly text: string;
  readonly rev: number;
  readonly updatedAt: string;
};
/** SRV-PREDANO-6: one published package; never changes once made. */
export type WorkConclusionPackage = {
  readonly id: string;
  readonly version: number;
  readonly text: string;
  readonly publishedAt: string;
  readonly contentSha256: string;
};
/** SRV-PREDANO-6: the own draft with its revision and the latest package of the work. */
export type TeacherWorkConclusionState = {
  readonly draft: WorkConclusionLockedDraft | null;
  readonly published: WorkConclusionPackage | null;
};
/** SRV-PREDANO-6: a publication: the state after it and the package of this call. */
export type WorkConclusionPublication = {
  readonly draft: WorkConclusionLockedDraft;
  readonly published: WorkConclusionPackage;
  readonly package: WorkConclusionPackage;
};

export type WorkConclusionRefusal = {
  readonly status: "unauthenticated" | "not_found" | "conflict" | "invalid" | "unavailable";
};
type Answer<T> = Promise<({ readonly status: "ok" } & T) | WorkConclusionRefusal>;

export type WorkConclusions = {
  forTeacher(token: string, documentId: string): Answer<{ readonly view: TeacherWorkConclusion }>;
  /**
   * Sets the caller's own draft; null clears it. ARH-C1: here and below expectedSubmissionId is
   * the submission the teacher was shown (null: none), if given.
   */
  saveDraft(
    token: string,
    documentId: string,
    text: string | null,
    expectedSubmissionId?: string | null,
  ): Answer<{ readonly view: TeacherWorkConclusion }>;
  /**
   * ARH-S9b: requestKey only with expectedSubmissionId. The same key again publishes nothing and
   * answers the current view, whose draft may be gone by then; with other content it is conflict.
   */
  publish(
    token: string,
    documentId: string,
    expectedSubmissionId?: string | null,
    requestKey?: string,
  ): Answer<{ readonly view: TeacherWorkConclusion }>;
  /** The owner's read: null before the first publication. */
  forStudent(
    token: string,
    documentId: string,
  ): Answer<{ readonly published: WorkConclusionPublished | null }>;
  /** SRV-PREDANO-6: the own draft with its revision and the latest package. */
  stateForTeacher(
    token: string,
    documentId: string,
  ): Answer<{ readonly state: TeacherWorkConclusionState }>;
  /** SRV-PREDANO-6: sets (null clears) the own draft only at the held revision (null: none). */
  saveDraftAt(
    token: string,
    documentId: string,
    text: string | null,
    rev: number | null,
    expectedSubmissionId?: string | null,
  ): Answer<{ readonly state: TeacherWorkConclusionState }>;
  /** SRV-PREDANO-6: publishes the own draft at revision rev; the same rev answers the same package. */
  publishPackage(
    token: string,
    documentId: string,
    rev: number,
    expectedSubmissionId?: string | null,
  ): Answer<{ readonly publication: WorkConclusionPublication }>;
  /** SRV-PREDANO-6: the owner's latest package; null before the first publication. */
  packageForStudent(
    token: string,
    documentId: string,
  ): Answer<{ readonly package: WorkConclusionPackage | null }>;
};

const VIEW = "draft_body, draft_updated_at, published_body, published_at";
const PACKAGE = "package_id, package_version, package_body, package_published_at, package_sha256";
const STATE = `draft_body, draft_rev::text AS draft_rev, draft_updated_at, ${PACKAGE}`;
const MADE = "made_id, made_version, made_body, made_published_at, made_sha256";
const SQL = {
  forTeacher: `SELECT ${VIEW} FROM collaboration.teacher_work_conclusion($1)`,
  saveDraft: `SELECT ${VIEW} FROM collaboration.save_work_conclusion_draft($1, $2)`,
  publish: `SELECT ${VIEW} FROM collaboration.publish_work_conclusion($1)`,
  publishForSubmission: `SELECT ${VIEW} FROM collaboration.publish_work_conclusion_for_submission($1, $2::uuid)`,
  publishForSubmissionWithKey: `SELECT ${VIEW} FROM collaboration.publish_work_conclusion_for_submission_with_key($1, $2::uuid, $3::uuid)`,
  forStudent: "SELECT body, published_at FROM collaboration.student_work_conclusion($1)",
  stateForTeacher: `SELECT ${STATE} FROM collaboration.teacher_work_conclusion_package($1)`,
  saveDraftAt: `SELECT ${STATE} FROM collaboration.save_work_conclusion_draft_rev($1, $2, $3)`,
  publishPackage: `SELECT ${STATE}, ${MADE} FROM collaboration.publish_work_conclusion_package($1, $2)`,
  publishPackageForSubmission: `SELECT ${STATE}, ${MADE} FROM collaboration.publish_work_conclusion_package_for_submission($1, $2::uuid, $3)`,
  packageForStudent: `SELECT ${PACKAGE} FROM collaboration.student_work_conclusion_package($1)`,
} as const;

/** Thrown inside the transaction for a row of an unexpected shape. */
class Malformed extends Error {}

/** The code of a database error; a getter or Proxy that throws has none. */
function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

function refusal(thrown: unknown): WorkConclusionRefusal {
  const code = codeOf(thrown);
  if (code === "ZD401") return { status: "unauthenticated" };
  if (code === "ZD403") return { status: "not_found" };
  if (code === "ZD409") return { status: "conflict" };
  if (code === "ZD422") return { status: "invalid" };
  return { status: "unavailable" };
}

/** An instant as the wire carries it (milliseconds, Z); anything else is malformed. */
function instantOf(value: unknown): string {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) throw new Malformed();
  return value.toISOString();
}

/** A text and its instant, both present or both null. */
function pairOf(text: unknown, at: unknown): { text: string; at: string } | null {
  if (text === null && at === null) return null;
  if (typeof text !== "string" || text === "") throw new Malformed();
  return { text, at: instantOf(at) };
}

function viewOf(rows: readonly Record<string, unknown>[]): TeacherWorkConclusion {
  if (rows.length !== 1) throw new Malformed();
  const row = rows[0]!;
  const draft = pairOf(row.draft_body, row.draft_updated_at);
  const published = pairOf(row.published_body, row.published_at);
  return {
    draft: draft === null ? null : { text: draft.text, updatedAt: draft.at },
    published: published === null ? null : { text: published.text, publishedAt: published.at },
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const SHA256 = /^[0-9a-f]{64}$/u;
const DECIMAL = /^(?:0|[1-9][0-9]{0,15})$/u;

/** A revision as the database sends it (bigint as text); only a safe integer is accepted. */
function revOf(value: unknown): number {
  if (typeof value !== "string" || !DECIMAL.test(value)) throw new Malformed();
  const rev = Number(value);
  if (!Number.isSafeInteger(rev)) throw new Malformed();
  return rev;
}

/** The draft of a state row: all three columns present or all null. */
function lockedDraftOf(row: Record<string, unknown>): WorkConclusionLockedDraft | null {
  if (row.draft_body === null && row.draft_rev === null && row.draft_updated_at === null) {
    return null;
  }
  if (typeof row.draft_body !== "string" || row.draft_body === "") throw new Malformed();
  return {
    text: row.draft_body,
    rev: revOf(row.draft_rev),
    updatedAt: instantOf(row.draft_updated_at),
  };
}

/** A package under the column prefix `p` (package or made): all present or all null. */
function packageOf(
  row: Record<string, unknown>,
  p: "package" | "made",
): WorkConclusionPackage | null {
  const id = row[`${p}_id`];
  const version = row[`${p}_version`];
  const text = row[`${p}_body`];
  const at = row[`${p}_published_at`];
  const sha = row[`${p}_sha256`];
  if (id === null && version === null && text === null && at === null && sha === null) return null;
  if (typeof id !== "string" || !UUID.test(id)) throw new Malformed();
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    throw new Malformed();
  }
  if (typeof text !== "string" || text === "") throw new Malformed();
  if (typeof sha !== "string" || !SHA256.test(sha)) throw new Malformed();
  return { id, version, text, publishedAt: instantOf(at), contentSha256: sha };
}

function stateOf(rows: readonly Record<string, unknown>[]): TeacherWorkConclusionState {
  if (rows.length !== 1) throw new Malformed();
  const row = rows[0]!;
  return { draft: lockedDraftOf(row), published: packageOf(row, "package") };
}

export function createWorkConclusions(withActor: WithActor): WorkConclusions {
  async function run<T>(
    token: string,
    documentId: string,
    fn: (tx: ActorTransaction, workId: string) => Promise<T>,
  ): Promise<T | WorkConclusionRefusal> {
    try {
      return await withWork(withActor, token, documentId, (tx, { id }) => fn(tx, id));
    } catch (thrown) {
      return thrown instanceof Malformed ? { status: "unavailable" } : refusal(thrown);
    }
  }
  const rowsOf = async (tx: ActorTransaction, sql: string, params: unknown[]) =>
    (await tx.query<Record<string, unknown>>(sql, params)).rows;
  const view =
    (sql: string, params: unknown[]) => async (tx: ActorTransaction, workId: string) => ({
      status: "ok" as const,
      view: viewOf(await rowsOf(tx, sql, [workId, ...params])),
    });

  const state =
    (sql: string, params: unknown[]) => async (tx: ActorTransaction, workId: string) => ({
      status: "ok" as const,
      state: stateOf(await rowsOf(tx, sql, [workId, ...params])),
    });

  return {
    stateForTeacher: (token, documentId) => run(token, documentId, state(SQL.stateForTeacher, [])),
    saveDraftAt: (token, documentId, text, rev, expectedSubmissionId) =>
      run(token, documentId, async (tx, workId) => {
        await holdShownSubmission(tx, workId, expectedSubmissionId);
        const held = rev === null ? null : String(rev);
        return state(SQL.saveDraftAt, [text, held])(tx, workId);
      }),
    publishPackage: (token, documentId, rev, expectedSubmissionId) =>
      run(token, documentId, async (tx, workId) => {
        const rows =
          expectedSubmissionId === undefined
            ? await rowsOf(tx, SQL.publishPackage, [workId, String(rev)])
            : await rowsOf(tx, SQL.publishPackageForSubmission, [
                workId,
                await resolveSubmissionRef(tx, workId, expectedSubmissionId),
                String(rev),
              ]);
        const { draft, published } = stateOf(rows);
        const made = packageOf(rows[0]!, "made");
        // A publication always answers the draft it published, the latest package and its own.
        if (draft === null || published === null || made === null) throw new Malformed();
        return { status: "ok" as const, publication: { draft, published, package: made } };
      }),
    packageForStudent: (token, documentId) =>
      run(token, documentId, async (tx, workId) => {
        const rows = await rowsOf(tx, SQL.packageForStudent, [workId]);
        if (rows.length > 1) throw new Malformed();
        const latest = rows.length === 0 ? null : packageOf(rows[0]!, "package");
        if (rows.length === 1 && latest === null) throw new Malformed();
        return { status: "ok" as const, package: latest };
      }),
    forTeacher: (token, documentId) => run(token, documentId, view(SQL.forTeacher, [])),
    saveDraft: (token, documentId, text, expectedSubmissionId) =>
      run(token, documentId, async (tx, workId) => {
        await holdShownSubmission(tx, workId, expectedSubmissionId);
        return view(SQL.saveDraft, [text])(tx, workId);
      }),
    publish: (token, documentId, expectedSubmissionId, requestKey) =>
      run(token, documentId, async (tx, workId) => {
        if (requestKey !== undefined) {
          // A key without the submission would be dropped in silence; no route sends one.
          if (expectedSubmissionId === undefined) throw new Malformed();
          const answer = await view(SQL.publishForSubmissionWithKey, [
            requestKey,
            await resolveSubmissionRef(tx, workId, expectedSubmissionId),
          ])(tx, workId);
          // A repeat answers what is stored now, and the teacher may have cleared the draft since.
          if (answer.view.published === null) throw new Malformed();
          return answer;
        }
        const answer = await (
          expectedSubmissionId === undefined
            ? view(SQL.publish, [])
            : view(SQL.publishForSubmission, [
                await resolveSubmissionRef(tx, workId, expectedSubmissionId),
              ])
        )(tx, workId);
        // A publication always answers the draft it published and the publication itself.
        if (answer.view.draft === null || answer.view.published === null) throw new Malformed();
        return answer;
      }),
    forStudent: (token, documentId) =>
      run(token, documentId, async (tx, workId) => {
        const rows = await rowsOf(tx, SQL.forStudent, [workId]);
        if (rows.length > 1) throw new Malformed();
        const pair = rows.length === 0 ? null : pairOf(rows[0]!.body, rows[0]!.published_at);
        if (rows.length === 1 && pair === null) throw new Malformed();
        return {
          status: "ok" as const,
          published: pair === null ? null : { text: pair.text, publishedAt: pair.at },
        };
      }),
  };
}
