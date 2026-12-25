// SRV-PRAVILA-FAKULTETA (migration 20261223200000_work_rules_choice.sql): the port of the
// student's choice of rules for one work. unit (the default) follows the Lekta profile of the
// institution, other a named profile of the catalogue, free no faculty rules. Every read and
// write goes through an RPC, never the table, and the student and institution come only from
// the session; a teacher has no call here, so nobody but the student sets or locks the choice.
//
// The profile id is checked against the catalogue here (lektaProfileOf, LEKTA_PROFILE_IDS)
// before the database checks its shape and the mode again. Refusals are outcomes, never thrown:
// ZD401 unauthorized, ZD403 not_found (one answer for every refusal, C-23), ZD422 invalid_input.
// Anything else is thrown, and so is an answer of another shape.
import { lektaProfileOf } from "../../domain/index.ts";

import type { WithActor } from "../index.ts";

export type WorkRulesMode = "unit" | "other" | "free";
export type WorkRulesChoice = { readonly mode: WorkRulesMode; readonly profileId: string | null };
export type WorkRulesChoiceInput = {
  readonly mode: WorkRulesMode;
  readonly profileId?: string | null;
};

// The closed lists of the contract (student.work-rules.get), as institution.work_rules_of answers.
export const RULES_SOURCES = ["student", "institution", "faculty", "none"] as const;
export const RULES_REASONS = [
  "free",
  "unavailable",
  "university",
  "no_unit",
  "no_profile",
  "offered",
  "study",
] as const;
export type WorkRulesSource = (typeof RULES_SOURCES)[number];
export type WorkRulesReason = (typeof RULES_REASONS)[number];

/** The guidelines the work follows now, and where they come from (app.my_work_rules, FAK-3-SRV). */
export type WorkRulesInForce = {
  readonly profileId: string | null;
  readonly source: WorkRulesSource;
  readonly reason: WorkRulesReason | null;
  readonly confirmed: boolean | null;
  readonly offered: readonly string[];
};
/** What the submission that holds recorded of them (app.my_submitted_rules_origin). */
export type WorkRulesSubmitted = {
  readonly source: WorkRulesSource | null;
  readonly reason: WorkRulesReason | "not_computed" | null;
};

type Refusal = { readonly status: "unauthorized" | "not_found" };
export type WorkRulesRead =
  | {
      readonly status: "read";
      readonly choice: WorkRulesChoice;
      readonly inForce: WorkRulesInForce;
      /** False for a member of a team whose document another member holds. */
      readonly mayChoose: boolean;
      readonly submitted: WorkRulesSubmitted | null;
    }
  | Refusal;
export type WorkRulesSave =
  | { readonly status: "saved"; readonly choice: WorkRulesChoice }
  | Refusal
  | { readonly status: "invalid_input" };

export type WorkRules = {
  read(token: string, assignmentId: string): Promise<WorkRulesRead>;
  save(token: string, assignmentId: string, input: WorkRulesChoiceInput): Promise<WorkRulesSave>;
};

const READ_SQL =
  'SELECT mode, profile_id AS "profileId" FROM institution.work_rules_choice_of($1::uuid)';
const SAVE_SQL =
  'SELECT mode, profile_id AS "profileId" FROM institution.save_work_rules_choice($1::uuid, $2::text, $3::text)';

const IN_FORCE_SQL =
  'SELECT profile_id AS "profileId", source, reason, confirmed, offered, may_choose AS "mayChoose" FROM app.my_work_rules($1::uuid)';
const SUBMITTED_SQL =
  'SELECT origin AS "source", reason FROM app.my_submitted_rules_origin($1::uuid)';

const MODES: readonly string[] = ["unit", "other", "free"];

/** The one row of a read or a save, checked; any other shape throws. */
export function choiceOf(rows: readonly { mode: unknown; profileId: unknown }[]): WorkRulesChoice {
  const row = rows.length === 1 ? rows[0] : undefined;
  if (
    row === undefined ||
    typeof row.mode !== "string" ||
    !MODES.includes(row.mode) ||
    (row.mode === "other"
      ? typeof row.profileId !== "string" || row.profileId === ""
      : row.profileId !== null)
  ) {
    throw new Error("workRules: malformed row");
  }
  return { mode: row.mode as WorkRulesMode, profileId: row.profileId as string | null };
}

const oneOf = (known: readonly string[], value: unknown) => known.some((one) => one === value);

/** The one row of app.my_work_rules, checked; any other shape throws. */
export function inForceOf(rows: readonly Record<string, unknown>[]): WorkRulesInForce {
  const { profileId, source, reason, confirmed, offered } =
    (rows.length === 1 ? rows[0] : undefined) ?? {};
  const held = typeof profileId === "string" && profileId !== "";
  if (
    !oneOf(RULES_SOURCES, source) ||
    (source !== "none") !== held ||
    (held
      ? reason !== null || typeof confirmed !== "boolean"
      : profileId !== null || confirmed !== null || !oneOf(RULES_REASONS, reason)) ||
    !Array.isArray(offered) ||
    !offered.every((id) => typeof id === "string")
  ) {
    throw new Error("workRules: malformed rules in force");
  }
  return { profileId, source, reason, confirmed, offered } as WorkRulesInForce;
}

/** What the submission recorded, or null without one that holds; any other shape throws. */
export function submittedOf(rows: readonly Record<string, unknown>[]): WorkRulesSubmitted | null {
  const row = rows[0];
  if (row === undefined) return null;
  const { source, reason } = row;
  if (
    rows.length > 1 ||
    (source !== null && !oneOf(RULES_SOURCES, source)) ||
    (reason !== null && !oneOf([...RULES_REASONS, "not_computed"], reason))
  ) {
    throw new Error("workRules: malformed submitted rules");
  }
  return { source, reason } as WorkRulesSubmitted;
}

/** Whether the input names a mode with exactly the profile it takes, from the catalogue. */
export function isWorkRulesInput(input: WorkRulesChoiceInput): boolean {
  const profileId = input.profileId ?? null;
  if (input.mode === "other") return profileId !== null && lektaProfileOf(profileId) !== null;
  return MODES.includes(input.mode) && profileId === null;
}

function codeOf(error: unknown): unknown {
  return (error as { code?: unknown } | null)?.code;
}

export function createWorkRules(withActor: WithActor): WorkRules {
  return {
    async read(token, assignmentId) {
      try {
        return await withActor(token, async (tx) => {
          const read = async (sql: string) =>
            (await tx.query<Record<string, unknown>>(sql, [assignmentId])).rows;
          // First the choice: it refuses everybody but the student of the work.
          const choice = await read(READ_SQL);
          const rules = await read(IN_FORCE_SQL);
          const inForce = inForceOf(rules);
          const mayChoose = rules[0]?.mayChoose;
          if (typeof mayChoose !== "boolean") throw new Error("workRules: malformed holder");
          return {
            status: "read" as const,
            choice: choiceOf(choice as { mode: unknown; profileId: unknown }[]),
            inForce,
            mayChoose,
            submitted: submittedOf(await read(SUBMITTED_SQL)),
          };
        });
      } catch (error) {
        const code = codeOf(error);
        if (code === "ZD401") return { status: "unauthorized" };
        if (code === "ZD403") return { status: "not_found" };
        throw error;
      }
    },
    async save(token, assignmentId, input) {
      if (!isWorkRulesInput(input)) return { status: "invalid_input" };
      try {
        const rows = await withActor(token, async (tx) => {
          const result = await tx.query(SAVE_SQL, [
            assignmentId,
            input.mode,
            input.profileId ?? null,
          ]);
          // Checked inside the transaction: an answer of another shape undoes the write.
          choiceOf(result.rows as { mode: unknown; profileId: unknown }[]);
          return result.rows;
        });
        return {
          status: "saved",
          choice: choiceOf(rows as { mode: unknown; profileId: unknown }[]),
        };
      } catch (error) {
        const code = codeOf(error);
        if (code === "ZD401") return { status: "unauthorized" };
        if (code === "ZD403") return { status: "not_found" };
        if (code === "ZD422") return { status: "invalid_input" };
        throw error;
      }
    },
  };
}
