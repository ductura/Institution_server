// The port of institution.admin_create_course (SRV-12 over SRV-07, Ductus#2028
// c.7008147932): the administrator of an institution creates a course and
// names its holder, in the form of institution-courses.ts (an outcome, never
// a throw). Who may is the RPC's (ZD403 for anyone who is not an
// administrator); the caller comes only from the session. One call is one
// withActor transaction: the course, then (F4 wave 2 #9, 1.9) its groups.
// NF-A-NOVA-GODINA-SRV (Ductus#2064, c.7606102037) adds opening an academic
// year: the preview (institution.admin_year_opening_preview, 20261222100000,
// which only reads) and the confirmation, which creates the chosen courses
// with the existing admin_create_course and create_seminar_group.
import { call, codeOf, type Refused, single, type Unavailable } from "./institution-courses.ts";
import type { ActorTransaction, WithActor } from "./with-actor.ts";

/** ZD401, ZD403, ZD409 (the same course with another policy or holder), ZD422 by name. */
export type AdminCourseOutcome =
  | {
      readonly status: "created";
      readonly id: string;
      readonly groups: readonly { readonly id: string; readonly name: string }[];
    }
  | Refused<"unauthenticated" | "forbidden" | "conflict" | "invalid">
  | Unavailable;

export type AdminCourseInput = {
  readonly name: string;
  readonly academicYear: string;
  readonly aiPolicy: string;
  /** One of the institution's AI levels (AI-RAZINE-KOLEGIJ-SRV); absent is NULL. */
  readonly aiLevelKey?: string;
  readonly holderId: string;
  /** The course's first groups, distinct names as the route checked them; may be empty. */
  readonly groups: readonly string[];
};

/** One row of the preview of opening a year (institution.admin_year_opening_preview). */
export type YearOpeningRow = {
  readonly sourceCourseId: string;
  readonly name: string;
  readonly aiPolicy: string;
  readonly holderId: string | null;
  readonly groups: readonly string[];
  readonly action: "create" | "exists" | "same_name" | "no_holder";
  readonly courseId: string | null;
};

/**
 * NF-A-NOVA-GODINA-SRV: the preview as the database answers it (one jsonb object). Its rows are
 * read here, because confirming acts on them; the HTTP edge checks the whole against the contract.
 */
export type YearOpeningPreview = Readonly<Record<string, unknown>> & {
  readonly courses: readonly YearOpeningRow[];
};

/** ZD401, ZD403 and ZD422 by name. */
export type YearOpeningPreviewOutcome =
  | { readonly status: "ok"; readonly preview: YearOpeningPreview }
  | Refused<"unauthenticated" | "forbidden" | "invalid">
  | Unavailable;

/** Each chosen course of the year before with its course in the new year, in preview order. */
export type YearOpeningOutcome =
  | {
      readonly status: "opened";
      readonly courses: readonly { readonly sourceCourseId: string; readonly courseId: string }[];
    }
  | Refused<"unauthenticated" | "forbidden" | "not_found" | "conflict" | "invalid">
  | Unavailable;

export type AdminCourses = {
  createCourse(token: string, course: AdminCourseInput): Promise<AdminCourseOutcome>;
};

/** The two steps of opening an academic year, on the same port as createCourse. */
export type AdminYearOpenings = {
  /** The overview of opening the year in the caller's institution; writes nothing. */
  previewYearOpening(token: string, academicYear: string): Promise<YearOpeningPreviewOutcome>;
  /**
   * Confirms the chosen rows of the preview (lowercase, distinct ids) in one transaction: the
   * preview again, then admin_create_course, admin_carry_course_unit and create_seminar_group for each row to create.
   */
  openYear(
    token: string,
    academicYear: string,
    sourceCourseIds: readonly string[],
  ): Promise<YearOpeningOutcome>;
};

const CREATE_SQL =
  "SELECT institution.admin_create_course($1::text, $2::text, $3::text, $4::uuid, $5::text) AS id";
// The course's groups as they stand, then each group made (create_seminar_group
// answers the same id for a name the course already has). Both allow the
// administrator of the course's institution (require_group_manager,
// migration 20261119170000), so no new function is needed.
const EXISTING_SQL = "SELECT group_id, name FROM institution.course_groups($1::uuid)";
const GROUP_SQL = "SELECT institution.create_seminar_group($1::uuid, $2::text) AS id";
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const REFUSED = new Map([
  ["ZD401", "unauthenticated"],
  ["ZD403", "forbidden"],
  ["ZD409", "conflict"],
  ["ZD422", "invalid"],
] as const);

type Group = { readonly id: string; readonly name: string };

/**
 * Makes the groups of the course just created or replayed, in the request's
 * order, into `made`. A course that already has groups (a replay, or groups the
 * holder added since) must have exactly these names, or it is the course's
 * conflict (ZD409), as admin_create_course's for another policy or holder; a
 * name the database refuses is its ZD422. Either rolls the course back too.
 * A row of the wrong form is false.
 */
async function makeGroups(
  tx: ActorTransaction,
  courseId: string,
  names: readonly string[],
  made: Group[],
): Promise<boolean> {
  const { rows } = await tx.query(EXISTING_SQL, [courseId]);
  const existing = rows.map((row) => (Object.hasOwn(row, "name") ? row.name : undefined));
  if (!existing.every((n): n is string => typeof n === "string")) return false;
  const wanted = new Set(names);
  if (
    existing.length > 0 &&
    !(existing.length === wanted.size && existing.every((n) => wanted.has(n)))
  ) {
    throw Object.assign(new Error("conflict"), { code: "ZD409" });
  }
  for (const name of names) {
    const id = single((await tx.query(GROUP_SQL, [courseId, name])).rows, "id");
    if (typeof id !== "string" || !UUID.test(id)) return false;
    made.push({ id: id.toLowerCase(), name });
  }
  return true;
}

const CARRY_UNIT_SQL = "SELECT institution.admin_carry_course_unit($1::uuid, $2::uuid)";
const PREVIEW_SQL = "SELECT institution.admin_year_opening_preview($1::text) AS preview";
const YEAR_REFUSED = new Map([
  ["ZD401", "unauthenticated"],
  ["ZD403", "forbidden"],
  ["ZD404", "not_found"],
  ["ZD409", "conflict"],
  ["ZD422", "invalid"],
] as const);
const ACTIONS: ReadonlySet<string> = new Set(["create", "exists", "same_name", "no_holder"]);
// Thrown inside a transaction for an answer of the wrong form; known only by identity.
const YEAR_MALFORMED: unique symbol = Symbol("year opening malformed");
const refusal = (code: string) => Object.assign(new Error(code), { code });

const isText = (value: unknown): value is string => typeof value === "string";
const isUuidOrNull = (value: unknown) => value === null || (isText(value) && UUID.test(value));

function isRow(value: unknown): value is YearOpeningRow {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return (
    isText(row["sourceCourseId"]) &&
    UUID.test(row["sourceCourseId"]) &&
    isText(row["name"]) &&
    isText(row["aiPolicy"]) &&
    isUuidOrNull(row["holderId"]) &&
    Array.isArray(row["groups"]) &&
    row["groups"].every(isText) &&
    isText(row["action"]) &&
    ACTIONS.has(row["action"]) &&
    isUuidOrNull(row["courseId"]) &&
    (row["action"] !== "exists" || row["courseId"] !== null) &&
    (row["action"] !== "create" || row["holderId"] !== null)
  );
}

/** The one preview object of a row whose courses are rows, or null for another form. */
function readPreview(rows: unknown): YearOpeningPreview | null {
  const preview = single(rows, "preview");
  if (preview === null || typeof preview !== "object" || Array.isArray(preview)) return null;
  const courses = (preview as Record<string, unknown>)["courses"];
  return Array.isArray(courses) && courses.every(isRow) ? (preview as YearOpeningPreview) : null;
}

type YearRefusal = Refused<"unauthenticated" | "forbidden" | "not_found" | "conflict" | "invalid">;

function yearFailure(thrown: unknown): YearRefusal | Unavailable {
  if (thrown === YEAR_MALFORMED) return { status: "unavailable", reason: "year_opening_malformed" };
  const code = codeOf(thrown);
  const status = typeof code === "string" ? YEAR_REFUSED.get(code as "ZD401") : undefined;
  return status === undefined ? { status: "unavailable", reason: "database_error" } : { status };
}

/**
 * Confirms in `tx`: the preview again (its advisory locks make two confirmations of the same
 * year take turns), every chosen id a row of it (else ZD404) and of action create or exists
 * (else ZD409), both checked before the first write; then each row to create is made by
 * admin_create_course and its groups (makeGroups), each existing one answered with its course.
 * Any later refusal rolls the whole back.
 */
async function confirmYear(
  tx: ActorTransaction,
  academicYear: string,
  sourceCourseIds: readonly string[],
): Promise<{ sourceCourseId: string; courseId: string }[]> {
  const preview = readPreview((await tx.query(PREVIEW_SQL, [academicYear])).rows);
  if (preview === null) throw YEAR_MALFORMED;
  const chosen = new Set(sourceCourseIds);
  const known = new Set(preview.courses.map((row) => row.sourceCourseId.toLowerCase()));
  if (sourceCourseIds.some((id) => !known.has(id))) throw refusal("ZD404");
  const rows = preview.courses.filter((row) => chosen.has(row.sourceCourseId.toLowerCase()));
  // Every chosen row is checked before the first write.
  if (rows.some((row) => row.action !== "create" && row.action !== "exists")) {
    throw refusal("ZD409");
  }
  const pairs: { sourceCourseId: string; courseId: string }[] = [];
  for (const row of rows) {
    const sourceCourseId = row.sourceCourseId.toLowerCase();
    if (row.action === "exists") {
      pairs.push({ sourceCourseId, courseId: row.courseId!.toLowerCase() });
      continue;
    }
    const id = single(
      // A course of the new year takes no level (AI-RAZINE-KOLEGIJ-SRV): it reads as the
      // template level of its policy, as the preview shows only the policy.
      (await tx.query(CREATE_SQL, [row.name, academicYear, row.aiPolicy, row.holderId, null])).rows,
      "id",
    );
    if (typeof id !== "string" || !UUID.test(id)) throw YEAR_MALFORMED;
    // FAK-15-SRV: the faculty that runs the course, or the university, goes on into the new year.
    await tx.query(CARRY_UNIT_SQL, [sourceCourseId, id]);
    if (!(await makeGroups(tx, id, row.groups, []))) throw YEAR_MALFORMED;
    pairs.push({ sourceCourseId, courseId: id.toLowerCase() });
  }
  return pairs;
}

export function createAdminCourses(withActor: WithActor): AdminCourses & AdminYearOpenings {
  return {
    async createCourse(token, { name, academicYear, aiPolicy, aiLevelKey, holderId, groups }) {
      const made: Group[] = [];
      const readId = (rows: unknown) => {
        const id = single(rows, "id");
        return typeof id === "string" && UUID.test(id) ? id.toLowerCase() : null;
      };
      const outcome = await call(
        withActor,
        token,
        CREATE_SQL,
        [name, academicYear, aiPolicy, holderId, aiLevelKey ?? null],
        readId,
        REFUSED,
        "admin_course_malformed",
        groups.length === 0 ? undefined : (tx, id) => makeGroups(tx, id, groups, made),
      );
      return "value" in outcome ? { status: "created", id: outcome.value, groups: made } : outcome;
    },
    async previewYearOpening(token, academicYear) {
      try {
        const preview = await withActor(token, async (tx) => {
          const found = readPreview((await tx.query(PREVIEW_SQL, [academicYear])).rows);
          if (found === null) throw YEAR_MALFORMED;
          return found;
        });
        return { status: "ok", preview };
      } catch (thrown) {
        const failure = yearFailure(thrown);
        // ZD404 and ZD409 are not the preview's; anything but its refusals is a fault.
        if (failure.status === "unavailable") return failure;
        const { status } = failure;
        return status === "not_found" || status === "conflict"
          ? { status: "unavailable", reason: "database_error" }
          : { status };
      }
    },
    async openYear(token, academicYear, sourceCourseIds) {
      try {
        const courses = await withActor(token, (tx) =>
          confirmYear(tx, academicYear, sourceCourseIds),
        );
        return { status: "opened", courses };
      } catch (thrown) {
        return yearFailure(thrown);
      }
    },
  };
}
