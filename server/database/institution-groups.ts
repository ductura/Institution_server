// The port of the seminar group RPCs (SRV-15, Ductus#2028 c.7008147932):
// institution.create_seminar_group, institution.assign_group_teacher and the
// reader institution.course_groups, in the form of institution-courses.ts (an
// outcome, never a throw). Who may is the RPC's (owner decision "A opcija",
// c.7016215710, migration 20261119170000: the teacher of the course, an
// administrator of its institution and, for a new group and the read, a
// collaborator of the course team; ZD403 alike for another institution's or
// an unknown course or group); the caller comes only from the session. One
// call is one withActor transaction of one statement.
import { call, type Refused, single, type Unavailable } from "./institution-courses.ts";
import type { WithActor } from "./with-actor.ts";

/** ZD401, ZD403, ZD422 (a name that is not a plain label) by name. */
export type GroupCreateOutcome =
  | { readonly status: "created"; readonly id: string }
  | Refused<"unauthenticated" | "forbidden" | "invalid">
  | Unavailable;

/** ZD401, ZD403, ZD422 (a teacher who is not confirmed) by name. */
export type GroupTeacherOutcome =
  | { readonly status: "assigned"; readonly assigned: boolean }
  | Refused<"unauthenticated" | "forbidden" | "invalid">
  | Unavailable;

export type CourseGroupTeacher = {
  readonly id: string;
  readonly givenName: string;
  readonly familyName: string;
};
export type CourseGroup = {
  readonly id: string;
  readonly name: string;
  readonly teachers: readonly CourseGroupTeacher[];
  readonly students: number;
};

/** ZD401, ZD403 by name; a row of another form, a teacher without a name included, is unavailable. */
export type CourseGroupsOutcome =
  | { readonly status: "read"; readonly groups: readonly CourseGroup[] }
  | Refused<"unauthenticated" | "forbidden">
  | Unavailable;

export type InstitutionGroups = {
  createGroup(token: string, courseId: string, name: string): Promise<GroupCreateOutcome>;
  assignGroupTeacher(
    token: string,
    groupId: string,
    teacherId: string,
  ): Promise<GroupTeacherOutcome>;
  readCourseGroups(token: string, courseId: string): Promise<CourseGroupsOutcome>;
};

const CREATE_SQL = "SELECT institution.create_seminar_group($1::uuid, $2::text) AS id";
// Whether a place was opened is the RPC's answer, decided under the course's
// group lock (20261119170000): an administrator does not read the group
// tables, so the port could not tell it from a read of its own.
const ASSIGN_SQL = "SELECT institution.assign_group_teacher($1::uuid, $2::uuid) AS assigned";
// The order of the contract (institution.course-groups.get): groups by name,
// then id; teachers by family and given name, then id; Croatian collation.
const GROUPS_SQL = `SELECT g.group_id AS id, g.name, g.students,
  (SELECT coalesce(pg_catalog.jsonb_agg(t ORDER BY (t ->> 'family_name') COLLATE "hr-x-icu",
                   (t ->> 'given_name') COLLATE "hr-x-icu", t ->> 'id'), '[]'::jsonb)
     FROM pg_catalog.jsonb_array_elements(g.teachers) t) AS teachers
  FROM institution.course_groups($1::uuid) g
 ORDER BY g.name COLLATE "hr-x-icu", g.group_id`;
const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const REFUSED = new Map([
  ["ZD401", "unauthenticated"],
  ["ZD403", "forbidden"],
  ["ZD422", "invalid"],
] as const);
const READ_REFUSED = new Map([
  ["ZD401", "unauthenticated"],
  ["ZD403", "forbidden"],
] as const);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

/** A teacher of the reader's jsonb, or null; a missing name is null, never guessed. */
function teacherOf(value: unknown): CourseGroupTeacher | null {
  if (!isRecord(value)) return null;
  const { id, given_name: givenName, family_name: familyName } = value;
  return typeof id === "string" && LOWER_UUID.test(id) && isText(givenName) && isText(familyName)
    ? { id, givenName, familyName }
    : null;
}

/** Every row of the reader, or null when any one is of another form. */
export function courseGroupsOf(rows: unknown): CourseGroup[] | null {
  if (!Array.isArray(rows)) return null;
  const groups: CourseGroup[] = [];
  for (const row of rows) {
    if (!isRecord(row)) return null;
    const { id, name, students, teachers } = row;
    if (typeof id !== "string" || !LOWER_UUID.test(id) || !isText(name)) return null;
    if (!Number.isSafeInteger(students) || (students as number) < 0) return null;
    if (!Array.isArray(teachers)) return null;
    const list = teachers.map(teacherOf);
    if (list.some((teacher) => teacher === null)) return null;
    groups.push({ id, name, teachers: list as CourseGroupTeacher[], students: students as number });
  }
  return groups;
}

export function createInstitutionGroups(withActor: WithActor): InstitutionGroups {
  return {
    async createGroup(token, courseId, name) {
      const readId = (rows: unknown) => {
        const id = single(rows, "id");
        return typeof id === "string" && UUID.test(id) ? id.toLowerCase() : null;
      };
      const outcome = await call(
        withActor,
        token,
        CREATE_SQL,
        [courseId, name],
        readId,
        REFUSED,
        "create_group_malformed",
      );
      return "value" in outcome ? { status: "created", id: outcome.value } : outcome;
    },
    async assignGroupTeacher(token, groupId, teacherId) {
      const readAssigned = (rows: unknown) => {
        const assigned = single(rows, "assigned");
        return typeof assigned === "boolean" ? assigned : null;
      };
      const outcome = await call(
        withActor,
        token,
        ASSIGN_SQL,
        [groupId, teacherId],
        readAssigned,
        REFUSED,
        "assign_teacher_malformed",
      );
      return "value" in outcome ? { status: "assigned", assigned: outcome.value } : outcome;
    },
    async readCourseGroups(token, courseId) {
      const outcome = await call(
        withActor,
        token,
        GROUPS_SQL,
        [courseId],
        courseGroupsOf,
        READ_REFUSED,
        "course_groups_malformed",
      );
      return "value" in outcome ? { status: "read", groups: outcome.value } : outcome;
    },
  };
}

// NF-A-UVOZ-NASTAVNIKA-SRV (Ductus#2071): the port of institution.preview_teacher_import,
// confirm_teacher_import and teacher_import (migration 20261223470000), the administrator's import
// of the institution's teachers, in the same form: an outcome, never a throw; who may is the RPC's
// (a confirmed administrator of the institution); the caller comes only from the session. One call
// is one withActor transaction of one statement. The database answers snake_case JSON; this is the
// one place it becomes camelCase.

/** What the database says of a row it was sent. */
export const TEACHER_IMPORT_DATABASE_STATUSES = [
  "new",
  "already_imported",
  "name_mismatch",
] as const;
export type TeacherImportDatabaseStatus = (typeof TEACHER_IMPORT_DATABASE_STATUSES)[number];

export type TeacherImportRow = {
  readonly identifier: string;
  readonly givenName: string;
  readonly familyName: string;
};

/** ZD401, ZD403, ZD422 by name. */
export type TeacherImportPreviewOutcome =
  | {
      readonly status: "previewed";
      readonly importId: string;
      readonly expiresAt: string;
      /** One per row, in the order sent. */
      readonly statuses: readonly TeacherImportDatabaseStatus[];
    }
  | Refused<"unauthenticated" | "forbidden" | "invalid">
  | Unavailable;

/** ZD401, ZD403, ZD404, ZD410 (expired) by name. */
export type TeacherImportConfirmOutcome =
  | {
      readonly status: "confirmed";
      readonly imported: number;
      readonly alreadyImported: number;
      readonly alreadyConfirmed: boolean;
    }
  | Refused<"unauthenticated" | "forbidden" | "not_found" | "expired">
  | Unavailable;

export type TeacherCandidate = TeacherImportRow & { readonly personId: string | null };
export type TeacherImportRecord = {
  readonly importId: string;
  readonly createdAt: string;
  readonly rowCount: number;
  readonly confirmedAt: string | null;
  readonly imported: number | null;
  readonly alreadyImported: number | null;
  readonly candidates: readonly TeacherCandidate[];
};

/** ZD401, ZD403, ZD404 by name. */
export type TeacherImportReadOutcome =
  | ({ readonly status: "read" } & TeacherImportRecord)
  | Refused<"unauthenticated" | "forbidden" | "not_found">
  | Unavailable;

export type TeacherImports = {
  preview(token: string, rows: readonly TeacherImportRow[]): Promise<TeacherImportPreviewOutcome>;
  confirm(token: string, importId: string): Promise<TeacherImportConfirmOutcome>;
  read(token: string, importId: string): Promise<TeacherImportReadOutcome>;
};

const IMPORT_PREVIEW_SQL = "SELECT institution.preview_teacher_import($1::jsonb) AS answer";
const IMPORT_CONFIRM_SQL = "SELECT institution.confirm_teacher_import($1::uuid) AS answer";
const IMPORT_READ_SQL = "SELECT institution.teacher_import($1::uuid) AS answer";
const MS_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const IMPORT_STATUSES = new Set<string>(TEACHER_IMPORT_DATABASE_STATUSES);
const IMPORT_MAX_ROWS = 1000;
const importRefusals = <S extends string>(extra: readonly (readonly [string, S])[]) =>
  new Map<string, "unauthenticated" | "forbidden" | S>([
    ["ZD401", "unauthenticated"],
    ["ZD403", "forbidden"],
    ...extra,
  ]);
const IMPORT_PREVIEW_REFUSED = importRefusals([["ZD422", "invalid"]] as const);
const IMPORT_CONFIRM_REFUSED = importRefusals([
  ["ZD404", "not_found"],
  ["ZD410", "expired"],
] as const);
const IMPORT_READ_REFUSED = importRefusals([["ZD404", "not_found"]] as const);

/** A plain object with exactly these own keys, or null. */
function exactKeys(value: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const own = Object.keys(value);
  if (own.length !== keys.length || !keys.every((key) => Object.hasOwn(value, key))) return null;
  return value as Record<string, unknown>;
}

const isImportCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= IMPORT_MAX_ROWS;
const isLabel = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length >= 1 && value.length <= max;

function readCandidate(value: unknown): TeacherCandidate | null {
  const row = exactKeys(value, ["identifier", "given_name", "family_name", "person_id"]);
  if (row === null) return null;
  const { identifier, given_name: givenName, family_name: familyName, person_id: personId } = row;
  if (!isLabel(identifier, 255) || !isLabel(givenName, 200) || !isLabel(familyName, 200))
    return null;
  if (personId !== null && (typeof personId !== "string" || !LOWER_UUID.test(personId)))
    return null;
  return { identifier, givenName, familyName, personId };
}

/** The answer of institution.teacher_import, or null for one of another form. */
export function readTeacherImportRecord(value: unknown): TeacherImportRecord | null {
  const answer = exactKeys(value, [
    "import_id",
    "created_at",
    "confirmed_at",
    "row_count",
    "imported",
    "already_imported",
    "candidates",
  ]);
  if (answer === null) return null;
  const { import_id: importId, created_at: createdAt, confirmed_at: confirmedAt } = answer;
  const { row_count: rowCount, imported, already_imported: already, candidates } = answer;
  if (typeof importId !== "string" || !LOWER_UUID.test(importId)) return null;
  if (typeof createdAt !== "string" || !MS_INSTANT.test(createdAt)) return null;
  if (!isImportCount(rowCount) || !Array.isArray(candidates)) return null;
  const confirmed = confirmedAt !== null;
  if (confirmed && (typeof confirmedAt !== "string" || !MS_INSTANT.test(confirmedAt))) return null;
  // Counts exist exactly when the import is confirmed, and none is imported before.
  if (
    confirmed
      ? !isImportCount(imported) || !isImportCount(already)
      : imported !== null || already !== null
  ) {
    return null;
  }
  if (candidates.length > (confirmed ? (imported as number) : 0)) return null;
  const read = candidates.map(readCandidate);
  if (read.some((one) => one === null)) return null;
  return {
    importId,
    createdAt,
    rowCount,
    confirmedAt: confirmedAt as string | null,
    imported: imported as number | null,
    alreadyImported: already as number | null,
    candidates: read as TeacherCandidate[],
  };
}

export function createTeacherImports(withActor: WithActor): TeacherImports {
  return {
    async preview(token, rows) {
      const sent = rows.length;
      const read = (result: unknown) => {
        const answer = exactKeys(single(result, "answer"), ["import_id", "expires_at", "statuses"]);
        if (answer === null) return null;
        const { import_id: id, expires_at: expiresAt, statuses } = answer;
        if (typeof id !== "string" || !LOWER_UUID.test(id)) return null;
        if (typeof expiresAt !== "string" || !MS_INSTANT.test(expiresAt)) return null;
        if (!Array.isArray(statuses) || statuses.length !== sent) return null;
        if (!statuses.every((one) => typeof one === "string" && IMPORT_STATUSES.has(one)))
          return null;
        return { importId: id, expiresAt, statuses: statuses as TeacherImportDatabaseStatus[] };
      };
      const sentRows = rows.map(({ identifier, givenName, familyName }) => ({
        identifier,
        givenName,
        familyName,
      }));
      const outcome = await call(
        withActor,
        token,
        IMPORT_PREVIEW_SQL,
        [JSON.stringify(sentRows)],
        read,
        IMPORT_PREVIEW_REFUSED,
        "teacher_import_preview_malformed",
      );
      return "value" in outcome ? { status: "previewed", ...outcome.value } : outcome;
    },

    async confirm(token, importId) {
      const read = (result: unknown) => {
        const answer = exactKeys(single(result, "answer"), [
          "imported",
          "already_imported",
          "already_confirmed",
        ]);
        if (answer === null) return null;
        const { imported, already_imported: already, already_confirmed: again } = answer;
        if (!isImportCount(imported) || !isImportCount(already) || typeof again !== "boolean") {
          return null;
        }
        return { imported, alreadyImported: already, alreadyConfirmed: again };
      };
      const outcome = await call(
        withActor,
        token,
        IMPORT_CONFIRM_SQL,
        [importId],
        read,
        IMPORT_CONFIRM_REFUSED,
        "teacher_import_confirm_malformed",
      );
      return "value" in outcome ? { status: "confirmed", ...outcome.value } : outcome;
    },

    async read(token, importId) {
      const outcome = await call(
        withActor,
        token,
        IMPORT_READ_SQL,
        [importId],
        (result) => readTeacherImportRecord(single(result, "answer")),
        IMPORT_READ_REFUSED,
        "teacher_import_read_malformed",
      );
      return "value" in outcome ? { status: "read", ...outcome.value } : outcome;
    },
  };
}
