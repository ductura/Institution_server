// R-94: which file is the submitted work. The server keeps the SHA-256 of every
// PDF it issued from a submission and later names the revision such a file
// shows. The access decision and the live submission are the database's
// (migration 20261231221000); no file and no text passes here.
import type { WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

export type SubmittedFileOutcome =
  | { readonly status: "ok"; readonly revision: number }
  | { readonly status: "not_found"; readonly reason?: "other_file" }
  | { readonly status: "unauthenticated" | "unavailable" };

export type WorkFiles = {
  /** The revision of the live submission the file with this hash shows. */
  find(token: string, documentId: string, fileSha256: string): Promise<SubmittedFileOutcome>;
  /**
   * Keeps the hash of a file just issued from the submitted text with the given
   * hash. A caller outside the relations of the map (ZD403) leaves no record;
   * any other failure is thrown.
   */
  issued(
    token: string,
    documentId: string,
    contentSha256: string,
    fileSha256: string,
  ): Promise<void>;
};

const FIND_SQL = "SELECT app.submitted_file_revision($1, $2)::text AS revision";
const ISSUED_SQL = "SELECT app.record_issued_work_file($1, $2, $3)";

const codeOf = (thrown: unknown): unknown =>
  thrown instanceof Error && "code" in thrown ? thrown.code : undefined;

export function createWorkFiles(withActor: WithActor): WorkFiles {
  return {
    async find(token, documentId, fileSha256) {
      try {
        const { rows } = await withWork(withActor, token, documentId, (tx, { id }) =>
          tx.query<{ revision: unknown }>(FIND_SQL, [id, fileSha256]),
        );
        if (rows.length !== 1) return { status: "unavailable" };
        const { revision } = rows[0]!;
        if (revision === null) return { status: "not_found", reason: "other_file" };
        const number = typeof revision === "string" ? Number(revision) : Number.NaN;
        return Number.isSafeInteger(number) && number > 0
          ? { status: "ok", revision: number }
          : { status: "unavailable" };
      } catch (thrown) {
        const code = codeOf(thrown);
        if (code === "ZD401") return { status: "unauthenticated" };
        if (code === "ZD403") return { status: "not_found" };
        return { status: "unavailable" };
      }
    },
    async issued(token, documentId, contentSha256, fileSha256) {
      try {
        await withWork(withActor, token, documentId, (tx, { id }) =>
          tx.query(ISSUED_SQL, [id, contentSha256, fileSha256]),
        );
      } catch (thrown) {
        if (codeOf(thrown) !== "ZD403") throw thrown;
      }
    },
  };
}
