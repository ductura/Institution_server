// Private Studio state on one work. The RPC checks the teacher's relation on
// every request. Only the session supplies the author and institution.
// The work is first named by the reference of the request (../work-ref).
import type { WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

export type Refusal = {
  readonly status: "unauthenticated" | "not_found" | "invalid" | "conflict" | "unavailable";
};

type Result<S extends "ok" | "saved"> = Promise<
  { readonly status: S; readonly revision: number; readonly state: string } | Refusal
>;

export type TeacherStudio = {
  get(token: string, documentId: string): Result<"ok">;
  save(token: string, documentId: string, expectedRevision: number, state: string): Result<"saved">;
};

const SQL = {
  get: "SELECT revision::text, state FROM collaboration.get_teacher_studio($1)",
  save: "SELECT revision::text, state FROM collaboration.save_teacher_studio($1, $2, $3)",
};

function refusal(error: unknown): Refusal {
  try {
    if (error && typeof error === "object" && "code" in error) {
      switch (error.code) {
        case "ZD401":
          return { status: "unauthenticated" };
        case "ZD403":
          return { status: "not_found" };
        case "ZD409":
          return { status: "conflict" };
        case "ZD422":
          return { status: "invalid" };
      }
    }
  } catch {
    // An unreadable database error also stays private.
  }
  return { status: "unavailable" };
}

export function isTeacherStudioState(state: unknown): state is string {
  if (typeof state !== "string" || Buffer.byteLength(state) > 262144) return false;
  try {
    const value: unknown = JSON.parse(state);
    return value !== null && typeof value === "object" && !Array.isArray(value);
  } catch {
    return false;
  }
}

export function createTeacherStudio(withActor: WithActor): TeacherStudio {
  async function run<S extends "ok" | "saved">(
    token: string,
    status: S,
    documentId: string,
    change?: { expectedRevision: number; state: string },
  ): Result<S> {
    try {
      return await withWork(withActor, token, documentId, async (tx, { id }) => {
        const { rows } = await tx.query<Record<string, unknown>>(
          change ? SQL.save : SQL.get,
          change ? [id, change.expectedRevision, change.state] : [id],
        );
        const row = rows[0];
        const revision = Number(row?.revision);
        // Throw inside the transaction so an unexpected write result rolls back.
        if (
          rows.length !== 1 ||
          !row ||
          !Number.isSafeInteger(revision) ||
          revision < 0 ||
          String(revision) !== row.revision ||
          !isTeacherStudioState(row.state) ||
          (revision === 0 && row.state !== "{}") ||
          (change && (revision !== change.expectedRevision + 1 || row.state !== change.state))
        ) {
          throw new Error("Unexpected Studio result");
        }
        return { status, revision, state: row.state };
      });
    } catch (error) {
      return refusal(error);
    }
  }
  return {
    get: (token, documentId) => run(token, "ok", documentId),
    save: (token, documentId, expectedRevision, state) =>
      run(token, "saved", documentId, { expectedRevision, state }),
  };
}
