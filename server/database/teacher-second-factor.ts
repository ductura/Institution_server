// IDE-2FA-SRV-NASTAVNIK: the database port of the institution setting "teachers
// must use two-step sign-in" (20261225540000: app.teacher_second_factor_read,
// app.teacher_second_factor_put). One withActor transaction over one RPC, which
// decides who may: only a confirmed administrator of the institution (ZD403
// otherwise). ZD401 is unauthenticated, ZD422 invalid, anything else, and a row
// of an unexpected shape, unavailable.
import type { WithActor } from "./with-actor.ts";

type Failure = {
  readonly status: "unauthenticated" | "forbidden" | "invalid" | "unavailable";
};
export type TeacherSecondFactorReadOutcome =
  { readonly status: "ok"; readonly required: boolean } | Failure;
export type TeacherSecondFactorWriteOutcome =
  { readonly status: "ok"; readonly changed: boolean } | Failure;

export type TeacherSecondFactorSetting = {
  /** An administrator reads whether the institution asks its teachers for two-step sign-in. */
  read(token: string): Promise<TeacherSecondFactorReadOutcome>;
  /** An administrator turns it on or off; changed is false when it already held this value. */
  put(token: string, required: boolean): Promise<TeacherSecondFactorWriteOutcome>;
};

export const TEACHER_SECOND_FACTOR_SQL = {
  read: "SELECT app.teacher_second_factor_read() AS required",
  put: "SELECT app.teacher_second_factor_put($1::boolean) AS changed",
} as const;

class Malformed extends Error {}

function failureOf(thrown: unknown): Failure {
  if (thrown instanceof Malformed) return { status: "unavailable" };
  let code: unknown;
  try {
    code = thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    code = undefined;
  }
  if (code === "ZD401") return { status: "unauthenticated" };
  if (code === "ZD403") return { status: "forbidden" };
  if (code === "ZD422") return { status: "invalid" };
  return { status: "unavailable" };
}

async function one(
  withActor: WithActor,
  token: string,
  text: string,
  values: readonly unknown[],
  column: string,
): Promise<boolean> {
  return withActor(token, async (tx) => {
    const rows = (await tx.query<Record<string, unknown>>(text, [...values])).rows;
    const value = rows[0]?.[column];
    if (rows.length !== 1 || typeof value !== "boolean") throw new Malformed();
    return value;
  });
}

export function createTeacherSecondFactorSetting(withActor: WithActor): TeacherSecondFactorSetting {
  return {
    async read(token) {
      try {
        const required = await one(
          withActor,
          token,
          TEACHER_SECOND_FACTOR_SQL.read,
          [],
          "required",
        );
        return { status: "ok", required };
      } catch (thrown) {
        return failureOf(thrown);
      }
    },
    async put(token, required) {
      try {
        const changed = await one(
          withActor,
          token,
          TEACHER_SECOND_FACTOR_SQL.put,
          [required],
          "changed",
        );
        return { status: "ok", changed };
      } catch (thrown) {
        return failureOf(thrown);
      }
    },
  };
}
