// The write of settings by level (S-1J-g, DAN-826-1a; contract Ductus#1836
// c.6916711449; D-297, D-298). The body of settings.values.put is checked
// against the route's contract and the settings catalogue before the port is
// called, so nothing the catalogue refuses reaches the database. Who may
// write which level, and the bounds of higher levels, the database decides
// (settings.set_value, DAN-801). A key of the teacher.* prefix
// (POST-SRV-NASTAVNIK-ZADANO) is written only by a caller with the confirmed
// teacher role at the own institution (institution.actor_has_role('teacher')):
// for anyone else the write is refused with SETTING_TEACHER_ROLE_REQUIRED
// before the port, and nothing is written. A key of the operator.* prefix
// (POST-SRV-OPERATER-OSOBNO) is written only by a caller whose network
// engineer appointment is in force at the own institution (app.my_account());
// for anyone else, an institution administrator among them, the write is
// refused with SETTING_OPERATOR_ROLE_REQUIRED, also before the port.
import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../contracts/index.ts";
import type {
  MyAccountReader,
  SettingsWriteOutcome,
  SettingsWriter,
  SettingWriteInput,
  TeacherAccessReader,
} from "../database/index.ts";
import {
  type AppError,
  boundOfFields,
  checkPersonalWrites,
  checkSettingWrite,
  isOperatorSettingKey,
  isTeacherSettingKey,
  type PersonalWrite,
  type Result,
} from "../domain/index.ts";

const PUT_ID = "settings.values.put";
const schema = ROUTES.find((route) => route.id === PUT_ID)?.request.body;
if (schema === undefined) throw new Error(`no contract body ${PUT_ID}`);
const BODY = schema;

export type SettingsService = {
  /** The parsed JSON body of settings.values.put; a refusal never calls the port. */
  put(token: string, body: unknown): Promise<Result<SettingsWriteOutcome>>;
};

const refuse = (code: string): { ok: false; error: AppError } => ({
  ok: false,
  error: { code, messageKey: "errors.invalidInput" },
});

/** The write of a body, or the code of the first rule it breaks. */
function writeOf(body: unknown): Result<SettingWriteInput> {
  // Own data properties only: an object with a prototype is not a JSON body.
  const plain =
    typeof body === "object" && body !== null && Object.getPrototypeOf(body) === Object.prototype;
  if (!plain || !Value.Check(BODY, body)) return refuse("SETTING_INVALID_BODY");
  const fields = body as Omit<SettingWriteInput, "bound"> & {
    locked: boolean;
    min: number | null;
    max: number | null;
  };
  if ((fields.level === "course") !== (fields.course !== null))
    return refuse("SETTING_COURSE_MISMATCH");
  const bound = boundOfFields(fields);
  if (!bound.ok) return bound;
  const checked = checkSettingWrite({ ...fields, bound: bound.value });
  if (!checked.ok) return checked;
  const { level, course, key, value } = fields;
  return { ok: true, value: { level, course, key, value, bound: bound.value } };
}

/** The answer of teacherKeysCheck: the keys may be written, or why not. */
export type TeacherKeysCheck = "allowed" | "unauthenticated" | { ok: false; error: AppError };

/**
 * May the caller write these keys? Keys outside the teacher.* prefix always
 * may, without a read; any teacher.* key needs the confirmed teacher role,
 * read from the session alone. A session that is no longer open is
 * `unauthenticated`, anyone else SETTING_TEACHER_ROLE_REQUIRED.
 */
export async function teacherKeysCheck(
  token: string,
  keys: readonly string[],
  teacherAccess: TeacherAccessReader,
): Promise<TeacherKeysCheck> {
  if (!keys.some(isTeacherSettingKey)) return "allowed";
  const access = await teacherAccess(token);
  if (!access.ok) return "unauthenticated";
  return access.access === "allowed" ? "allowed" : refuse("SETTING_TEACHER_ROLE_REQUIRED");
}

/** The code of a write of an operator.* key by a caller without the role. */
export const OPERATOR_ROLE_REQUIRED = "SETTING_OPERATOR_ROLE_REQUIRED";

/** The answer of operatorKeysCheck: the keys may be written, or why not. */
export type OperatorKeysCheck = "allowed" | "unauthenticated" | { ok: false; error: AppError };

/**
 * May the caller write these keys? Keys outside the operator.* prefix always
 * may, without a read; any operator.* key needs the network engineer role in
 * force, read from the session alone. A session that is no longer open is
 * `unauthenticated`, anyone else SETTING_OPERATOR_ROLE_REQUIRED.
 */
export async function operatorKeysCheck(
  token: string,
  keys: readonly string[],
  readAccount: MyAccountReader,
): Promise<OperatorKeysCheck> {
  if (!keys.some(isOperatorSettingKey)) return "allowed";
  const account = await readAccount(token);
  if (!account.ok) return "unauthenticated";
  return account.value.roles.includes("network_engineer")
    ? "allowed"
    : { ok: false, error: { code: OPERATOR_ROLE_REQUIRED, messageKey: "errors.forbidden" } };
}

export function createSettingsService(
  writer: SettingsWriter,
  teacherAccess: TeacherAccessReader,
  readAccount: MyAccountReader,
): SettingsService {
  return {
    async put(token, body) {
      const write = writeOf(body);
      if (!write.ok) return write;
      const role = await teacherKeysCheck(token, [write.value.key], teacherAccess);
      if (role === "unauthenticated") return { ok: true, value: { status: "unauthenticated" } };
      if (role !== "allowed") return role;
      const operator = await operatorKeysCheck(token, [write.value.key], readAccount);
      if (operator === "unauthenticated") return { ok: true, value: { status: "unauthenticated" } };
      if (operator !== "allowed") return operator;
      return { ok: true, value: await writer.setValue(token, write.value) };
    },
  };
}

// POST-SRV-OSOBNO-TEMELJ: the body of settings.personal.patch is checked
// against the route's contract and the personal catalogue before the port is
// called, so a set with any key the catalogue refuses reaches the database
// with none of its keys. The route then asks teacherKeysCheck for the whole
// set, so one teacher.* key of a caller without the role refuses all of it,
// and operatorKeysCheck the same way for operator.* keys.
const PATCH_ID = "settings.personal.patch";
const patchSchema = ROUTES.find((route) => route.id === PATCH_ID)?.request.body;
if (patchSchema === undefined) throw new Error(`no contract body ${PATCH_ID}`);
const PATCH_BODY = patchSchema;

/** The writes of a parsed settings.personal.patch body, or the code of the first rule it breaks. */
export function personalWritesOf(body: unknown): Result<readonly PersonalWrite[]> {
  const plain =
    typeof body === "object" && body !== null && Object.getPrototypeOf(body) === Object.prototype;
  if (!plain || !Value.Check(PATCH_BODY, body)) return refuse("SETTING_INVALID_BODY");
  const writes = (body as { values: PersonalWrite[] }).values.map(({ key, value }) => ({
    key,
    value,
  }));
  const checked = checkPersonalWrites(writes);
  return checked.ok ? { ok: true, value: writes } : checked;
}
