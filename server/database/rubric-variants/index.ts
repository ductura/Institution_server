// OC-225, OC-226 and OC-309: migration 20270102260000. The rubric of an assignment in other
// languages and in plain language. The database decides who may and what is the same rubric in
// other words, and raises ZD401, ZD404, ZD409 and ZD422; they are not caught here, the HTTP edge
// maps them. Every write answers what the teacher reads after it, in the same transaction.
import type { RubricCriterion } from "../assignment-rubric/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";

export type StudentRubricVariant = {
  language: string;
  plain: boolean;
  criteria: RubricCriterion[];
};
export type TeacherRubricVariant = StudentRubricVariant & {
  revision: number;
  rubricVersion: number;
  /** ISO time of the confirmation; null while unconfirmed. */
  confirmedAt: string | null;
};
export type RubricVariants<Variant> = {
  version: number;
  authoritativeLanguage: string | null;
  variants: Variant[];
};
export type RubricVariantText = StudentRubricVariant & {
  rubricVersion: number;
  expectedRevision: number;
};

async function read<Variant>(
  tx: ActorTransaction,
  assignmentId: string,
  side: "teacher" | "student",
): Promise<RubricVariants<Variant>> {
  const { rows } = await tx.query<RubricVariants<Variant>>(
    `SELECT version, language AS "authoritativeLanguage", variants
       FROM app.read_assignment_rubric_variants($1::uuid, $2::text)`,
    [assignmentId, side],
  );
  if (rows.length !== 1) throw new Error("invalid rubric variants read");
  return rows[0]!;
}

export function createRubricVariants(withActor: WithActor) {
  const write = (token: string, assignmentId: string, sql: string, values: readonly unknown[]) =>
    withActor(token, async (tx) => {
      await tx.query(sql, [assignmentId, ...values]);
      return read<TeacherRubricVariant>(tx, assignmentId, "teacher");
    });
  return {
    /** The latest text of every variant, for a teacher of the assignment. */
    forTeacher: (token: string, assignmentId: string) =>
      withActor(token, (tx) => read<TeacherRubricVariant>(tx, assignmentId, "teacher")),
    /** Only confirmed texts of the latest version, for a student of the assignment. */
    forStudent: (token: string, assignmentId: string) =>
      withActor(token, (tx) => read<StudentRubricVariant>(tx, assignmentId, "student")),
    setLanguage: (token: string, assignmentId: string, language: string) =>
      write(token, assignmentId, "SELECT app.set_assignment_rubric_language($1::uuid, $2::text)", [
        language,
      ]),
    /** Adds an unconfirmed text in place of the one before it. */
    save: (token: string, assignmentId: string, text: RubricVariantText) =>
      write(
        token,
        assignmentId,
        "SELECT app.save_assignment_rubric_variant($1::uuid, $2::text, $3::boolean, $4::integer, $5::integer, $6::jsonb)",
        [
          text.language,
          text.plain,
          text.rubricVersion,
          text.expectedRevision,
          JSON.stringify(text.criteria),
        ],
      ),
    /** Confirms exactly the revision the teacher read. */
    confirm: (
      token: string,
      assignmentId: string,
      { language, plain, revision }: { language: string; plain: boolean; revision: number },
    ) =>
      write(
        token,
        assignmentId,
        "SELECT app.confirm_assignment_rubric_variant($1::uuid, $2::text, $3::boolean, $4::integer)",
        [language, plain, revision],
      ),
  };
}

export type RubricVariantsStore = ReturnType<typeof createRubricVariants>;
