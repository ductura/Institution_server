// Private Studio notebook of a student on her own work
// (docs/contracts/student-studio-v1.md). The RPC checks on every request that
// the session's person is the work's student; only the session supplies the
// owner and institution.
import type { WithActor } from "../index.ts";

export type Refusal = {
  readonly status: "unauthenticated" | "not_found" | "invalid" | "conflict" | "unavailable";
};

type Result<S extends "ok" | "saved"> = Promise<
  { readonly status: S; readonly revision: number; readonly state: string } | Refusal
>;

export type StudentStudio = {
  get(token: string, documentId: string): Result<"ok">;
  save(token: string, documentId: string, expectedRevision: number, state: string): Result<"saved">;
};

const SQL = {
  get: "SELECT revision::text, state FROM collaboration.get_student_studio($1)",
  save: "SELECT revision::text, state FROM collaboration.save_student_studio($1, $2, $3)",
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

// The rule of collaboration.is_student_studio_state: a JSON object of at most
// 256 KiB of UTF-8, with no base64 data: URL anywhere once escapes are read,
// and nothing the database's jsonb refuses (U+0000, a lone surrogate).
export function isStudentStudioState(state: unknown): state is string {
  if (typeof state !== "string" || Buffer.byteLength(state) > 262144) return false;
  let value: unknown;
  try {
    value = JSON.parse(state);
  } catch {
    return false;
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  // JSON.stringify writes every character but U+0000-U+001F, quotes,
  // backslashes and lone surrogates as itself; an escape is a backslash not
  // itself escaped.
  const plain = JSON.stringify(value).toLowerCase();
  if (/(?<!\\)(?:\\\\)*\\u(?:0000|d[89a-f][0-9a-f]{2})/.test(plain)) return false;
  const data = plain.indexOf("data:");
  return data < 0 || !plain.includes(";base64,", data + 5);
}

export function createStudentStudio(withActor: WithActor): StudentStudio {
  async function run<S extends "ok" | "saved">(
    token: string,
    status: S,
    documentId: string,
    change?: { expectedRevision: number; state: string },
  ): Result<S> {
    try {
      return await withActor(token, async (tx) => {
        const { rows } = await tx.query<Record<string, unknown>>(
          change ? SQL.save : SQL.get,
          change ? [documentId, change.expectedRevision, change.state] : [documentId],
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
          !isStudentStudioState(row.state) ||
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
