// The caller's own ISVU sync for GET /api/v1/me/isvu-sync (SRV-DS-ISVU-SINK,
// Ductus#2063): one withActor transaction, one statement over
// app.my_isvu_sync(), which takes no argument and answers exactly one row for
// the session's person. syncedAt is the confirmed_at of the latest counted
// ISVU import (null without one); unrecognized is whether ISVU recognised the
// person in no course. ZD401 (no live session) is `unauthenticated`; any other
// error, and a result that is not one such row, is thrown on and the route
// answers it as 503.
import type { WithActor } from "./with-actor.ts";
import { namesWithheld } from "./work-ref/index.ts";

export type MyIsvuSync = {
  /** Date.toISOString of the latest counted confirmation, or null. */
  readonly syncedAt: string | null;
  readonly unrecognized: boolean;
};

export type MyIsvuSyncResult =
  | { readonly ok: true; readonly value: MyIsvuSync }
  | { readonly ok: false; readonly reason: "unauthenticated" };

export type MyIsvuSyncReader = (token: string) => Promise<MyIsvuSyncResult>;

const READ_SQL = `SELECT s.synced_at AS "syncedAt", s.unrecognized FROM app.my_isvu_sync() s`;

type Row = { syncedAt: unknown; unrecognized: unknown };

/** The answer for the rows of app.my_isvu_sync(); throws on any other shape. */
export function myIsvuSyncOf(rows: readonly Row[]): MyIsvuSync {
  const row = rows.length === 1 ? rows[0] : undefined;
  const at = row?.syncedAt;
  if (
    row === undefined ||
    typeof row.unrecognized !== "boolean" ||
    (at !== null && !(at instanceof Date && Number.isFinite(at.getTime())))
  ) {
    throw new Error("myIsvuSync: malformed row");
  }
  return { syncedAt: at === null ? null : at.toISOString(), unrecognized: row.unrecognized };
}

export function createMyIsvuSyncReader(withActor: WithActor): MyIsvuSyncReader {
  return async (token) => {
    try {
      const rows = await withActor(token, async (tx) => (await tx.query<Row>(READ_SQL)).rows);
      return { ok: true, value: myIsvuSyncOf(rows) };
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === "ZD401") {
        return { ok: false, reason: "unauthenticated" };
      }
      throw error;
    }
  };
}

// NF-N-ISVU-OCJ-SRV (Ductus#2071): the teacher's grade export to the trial
// ISVU source, over app.isvu_grade_export_preview and
// app.isvu_grade_export_confirm (20261223120000). No grade reaches the
// database: the preview names only the students, the confirmation only how
// many grades go out. Each step is ONE withActor transaction in which the
// caller's `within` runs after the database answered; when `within` throws an
// IsvuGradeRollback the transaction is rolled back (nothing kept, nothing
// confirmed) and its answer is returned. Anything else thrown is thrown on.
// ZD401 is `unauthenticated`, ZD403 `forbidden`, ZD404 `not_found`, ZD422
// `invalid`; the codes carry no input.

/** Thrown by `within` to roll the step back and answer `answer`. */
export class IsvuGradeRollback<T> extends Error {
  readonly answer: T;
  constructor(answer: T) {
    super("isvu grade export rolled back");
    this.answer = answer;
  }
}

export type IsvuGradeRefusal = "unauthenticated" | "forbidden" | "not_found" | "invalid";

export type IsvuGradePreviewed = {
  /** app.current_institution_slug() of the session; the route reads the ISVU setting by it. */
  readonly institutionSlug: string | null;
  readonly exportId: string;
  readonly expiresAt: string;
  /** The named ids that are open students of the course, with their AAI@EduHr identifier. */
  readonly students: readonly { readonly studentId: string; readonly identifier: string }[];
};

export type IsvuGradeConfirmation = { readonly institutionSlug: string | null } & (
  | {
      readonly outcome: "confirmed" | "replayed" | "already_confirmed";
      readonly sentCount: number;
      readonly confirmedAt: string;
    }
  | { readonly outcome: "expired" }
);

export type IsvuGradeStep<T> =
  | { readonly status: "done"; readonly value: T }
  | { readonly status: "rolled_back"; readonly value: T }
  | { readonly status: "practice_assignment" }
  | { readonly status: IsvuGradeRefusal };

export type IsvuGradeExports = {
  preview<T>(
    token: string,
    input: {
      readonly courseId: string;
      readonly assignmentId: string | null;
      readonly studentIds: readonly string[];
    },
    within: (previewed: IsvuGradePreviewed) => Promise<T>,
  ): Promise<IsvuGradeStep<T>>;
  confirm<T>(
    token: string,
    input: {
      readonly courseId: string;
      readonly exportId: string;
      readonly requestKey: string;
      readonly sent: number | null;
    },
    within: (confirmation: IsvuGradeConfirmation) => Promise<T>,
  ): Promise<IsvuGradeStep<T>>;
};

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const IDENTIFIER = /^[!-?A-~]{1,128}@[a-z0-9.-]{1,126}$/;
const REFUSALS: ReadonlyMap<string, IsvuGradeRefusal> = new Map([
  ["ZD401", "unauthenticated"],
  ["ZD403", "forbidden"],
  ["ZD404", "not_found"],
  ["ZD422", "invalid"],
]);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The preview's answer; throws on any other shape. Null for practice_assignment. */
export function isvuGradePreviewOf(
  value: unknown,
  institutionSlug: string | null = null,
): IsvuGradePreviewed | null {
  if (isObject(value) && value.outcome === "practice_assignment") return null;
  if (
    !isObject(value) ||
    value.outcome !== "previewed" ||
    typeof value.export_id !== "string" ||
    !ID.test(value.export_id) ||
    typeof value.expires_at !== "string" ||
    !AT.test(value.expires_at) ||
    !Array.isArray(value.students)
  ) {
    throw new Error("isvuGradePreview: malformed answer");
  }
  const students = value.students.map((row: unknown) => {
    if (
      !isObject(row) ||
      typeof row.student_id !== "string" ||
      !ID.test(row.student_id) ||
      typeof row.identifier !== "string" ||
      !IDENTIFIER.test(row.identifier)
    ) {
      throw new Error("isvuGradePreview: malformed student");
    }
    return { studentId: row.student_id, identifier: row.identifier };
  });
  return { institutionSlug, exportId: value.export_id, expiresAt: value.expires_at, students };
}

/** The confirmation's answer; throws on any other shape. */
export function isvuGradeConfirmationOf(
  value: unknown,
  institutionSlug: string | null = null,
): IsvuGradeConfirmation {
  if (isObject(value) && value.outcome === "expired")
    return { institutionSlug, outcome: "expired" };
  if (
    !isObject(value) ||
    (value.outcome !== "confirmed" &&
      value.outcome !== "replayed" &&
      value.outcome !== "already_confirmed") ||
    !Number.isInteger(value.sent_count) ||
    (value.sent_count as number) < 0 ||
    typeof value.confirmed_at !== "string" ||
    !AT.test(value.confirmed_at)
  ) {
    throw new Error("isvuGradeConfirmation: malformed answer");
  }
  return {
    institutionSlug,
    outcome: value.outcome,
    sentCount: value.sent_count as number,
    confirmedAt: value.confirmed_at,
  };
}

const PREVIEW_SQL = `SELECT app.isvu_grade_export_preview($1::uuid, $2::uuid, $3::uuid[]) AS answer,
    app.current_institution_slug() AS slug`;
const CONFIRM_SQL = `SELECT app.isvu_grade_export_confirm($1::uuid, $2::uuid, $3::uuid, $4::integer) AS answer,
    app.current_institution_slug() AS slug`;
type StepRow = { answer: unknown; slug: unknown };
const slugOf = (row: StepRow) => (typeof row.slug === "string" ? row.slug : null);

class NamesWithheld extends Error {}

export function createIsvuGradeExports(withActor: WithActor): IsvuGradeExports {
  async function step<T>(
    token: string,
    run: (tx: Parameters<Parameters<WithActor>[1]>[0]) => Promise<IsvuGradeStep<T>>,
  ): Promise<IsvuGradeStep<T>> {
    try {
      return await withActor(token, run);
    } catch (error) {
      if (error instanceof IsvuGradeRollback)
        return { status: "rolled_back", value: error.answer as T };
      if (error instanceof NamesWithheld) return { status: "not_found" };
      const code = (error as { code?: unknown } | null)?.code;
      const refusal = typeof code === "string" ? REFUSALS.get(code) : undefined;
      if (refusal !== undefined) return { status: refusal };
      throw error;
    }
  }
  return {
    preview: <T>(
      token: string,
      input: Parameters<IsvuGradeExports["preview"]>[1],
      within: (previewed: IsvuGradePreviewed) => Promise<T>,
    ) =>
      step<T>(token, async (tx) => {
        const { rows } = await tx.query<StepRow>(PREVIEW_SQL, [
          input.courseId,
          input.assignmentId,
          [...input.studentIds],
        ]);
        if (rows.length !== 1) throw new Error("isvuGradePreview: not one row");
        const previewed = isvuGradePreviewOf(rows[0]!.answer, slugOf(rows[0]!));
        if (previewed === null) return { status: "practice_assignment" };
        // The form names every student. While the assignment's works go without a name there is no
        // form to give, and the transaction is rolled back, so no export is stored.
        if (input.assignmentId !== null && (await namesWithheld(tx, input.assignmentId)))
          throw new NamesWithheld();
        return { status: "done", value: await within(previewed) };
      }),
    confirm: <T>(
      token: string,
      input: Parameters<IsvuGradeExports["confirm"]>[1],
      within: (confirmation: IsvuGradeConfirmation) => Promise<T>,
    ) =>
      step<T>(token, async (tx) => {
        const { rows } = await tx.query<StepRow>(CONFIRM_SQL, [
          input.courseId,
          input.exportId,
          input.requestKey,
          input.sent,
        ]);
        if (rows.length !== 1) throw new Error("isvuGradeConfirmation: not one row");
        const confirmation = isvuGradeConfirmationOf(rows[0]!.answer, slugOf(rows[0]!));
        return { status: "done", value: await within(confirmation) };
      }),
  };
}
