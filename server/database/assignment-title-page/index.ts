// The port of the title page of an assignment (ED-POCETNI-PAPIR-SRV; migration 20261225530000):
// the student of the assignment (of its course, or of the running mentorship) reads the values
// of the title page of the own work, whether or not the assignment uses a work template. The
// database answers the values and the Lekta profile that applies to the work
// (app.read_assignment_title_page); whether the title page is required comes from the Lekta
// package of that profile here, for a submitted work as it was at its submission
// (LEKTA-PRAVILA-PRI-PREDAJI: a title page never becomes required afterwards). The caller comes only from the session.
//
// Refusals are outcomes, never thrown: ZD401 unauthorized, ZD403 not_found (one answer for
// every refusal, C-23), ZD422 invalid_input. Anything else is thrown, also a row outside the
// expected shape.
import { lektaRulesOf, type LektaRules, type LektaRulesOf } from "../../domain/index.ts";
import type { WithActor } from "../index.ts";
import { readSubmittedRules, rulesInForce, type SubmittedRules } from "../settings/index.ts";

export const TITLE_PAGE_WORK_TYPES = [
  "short_paper",
  "essay",
  "seminar_paper",
  "bachelor_thesis",
  "master_thesis",
  "specialist_thesis",
  "doctoral_thesis",
] as const;
export type TitlePageWorkType = (typeof TITLE_PAGE_WORK_TYPES)[number];

export type TitlePageValues = {
  readonly university: string | null;
  readonly faculty: string;
  readonly workType: TitlePageWorkType;
  readonly mentor: string | null;
  readonly author: string | null;
  /** No source of the place exists yet; always null. */
  readonly place: null;
  readonly year: number;
};

export type AssignmentTitlePage = {
  readonly titlePageValues: TitlePageValues;
  readonly titlePageRequired: boolean;
};

export type AssignmentTitlePageRefusal = {
  readonly status: "unauthorized" | "not_found" | "invalid_input";
};

export type AssignmentTitlePageReadResult =
  { readonly status: "found"; readonly page: AssignmentTitlePage } | AssignmentTitlePageRefusal;

const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const isId = (value: unknown): value is string =>
  typeof value === "string" && LOWER_UUID.test(value);

function codeOf(error: unknown): unknown {
  try {
    return error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
  } catch {
    return undefined;
  }
}

const REFUSALS = new Map<unknown, AssignmentTitlePageRefusal>([
  ["ZD401", { status: "unauthorized" }],
  ["ZD403", { status: "not_found" }],
  ["ZD422", { status: "invalid_input" }],
]);

const REQUIRED_SECTIONS = "required-sections";
const TITLE_PAGE_PREFIX = "naslov";

/**
 * Whether these Lekta rules require a title page: a confirmed rule of the
 * required sections whose list names one ("naslovnica", "naslovna stranica", "naslovni list").
 * No rules, no such rule or an unconfirmed one: false.
 */
export function titlePageRequiredBy(rules: Pick<LektaRules, "pravila"> | null): boolean {
  if (rules === null) return false;
  return rules.pravila.some(
    (rule) =>
      rule.status === "potvrdeno" &&
      (rule.checkId === REQUIRED_SECTIONS || rule.id.endsWith(`--${REQUIRED_SECTIONS}`)) &&
      Array.isArray(rule.vrijednost) &&
      rule.vrijednost.some(
        (item) =>
          typeof item === "string" &&
          item.trim().toLocaleLowerCase("hr").startsWith(TITLE_PAGE_PREFIX),
      ),
  );
}

type TitlePageRow = {
  university: unknown;
  faculty: unknown;
  workType: unknown;
  mentor: unknown;
  author: unknown;
  year: unknown;
  profileId: unknown;
};

const textOrNull = (value: unknown): value is string | null =>
  value === null || (typeof value === "string" && value.length > 0);
const isWorkType = (value: unknown): value is TitlePageWorkType =>
  typeof value === "string" && (TITLE_PAGE_WORK_TYPES as readonly string[]).includes(value);

function pageOf(
  row: TitlePageRow,
  submitted: SubmittedRules | null,
  rulesOf: LektaRulesOf,
): AssignmentTitlePage {
  const { university, faculty, workType, mentor, author, year, profileId } = row;
  if (
    !textOrNull(university) ||
    typeof faculty !== "string" ||
    faculty.length === 0 ||
    !isWorkType(workType) ||
    !textOrNull(mentor) ||
    !textOrNull(author) ||
    typeof year !== "number" ||
    !Number.isInteger(year) ||
    !textOrNull(profileId)
  ) {
    throw new Error("invalid assignment title page");
  }
  return {
    titlePageValues: { university, faculty, workType, mentor, author, place: null, year },
    titlePageRequired: titlePageRequiredBy(
      rulesInForce(submitted, profileId, rulesOf)?.rules ?? null,
    ),
  };
}

export function createAssignmentTitlePage(
  withActor: WithActor,
  rulesOf: LektaRulesOf = lektaRulesOf,
) {
  return {
    /** The student of the assignment reads the values of the title page of the own work. */
    async read(token: string, assignmentId: string): Promise<AssignmentTitlePageReadResult> {
      if (!isId(assignmentId)) return { status: "not_found" };
      try {
        return await withActor(token, async (tx): Promise<AssignmentTitlePageReadResult> => {
          const { rows } = await tx.query<TitlePageRow>(
            `SELECT university, faculty, work_type AS "workType", mentor, author, year,
                    profile_id AS "profileId"
               FROM app.read_assignment_title_page($1::uuid)`,
            [assignmentId],
          );
          const row = rows[0];
          if (rows.length !== 1 || row === undefined) {
            throw new Error("invalid assignment title page");
          }
          const submitted = await readSubmittedRules(tx, "mine", assignmentId);
          return { status: "found", page: pageOf(row, submitted, rulesOf) };
        });
      } catch (error) {
        const refusal = REFUSALS.get(codeOf(error));
        if (refusal !== undefined) return refusal;
        throw error;
      }
    },
  };
}

export type AssignmentTitlePageStore = ReturnType<typeof createAssignmentTitlePage>;
