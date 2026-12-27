// PODUDARNOST-SRV (D-260): the version of a work whose similarity is checked and
// the relation of the person who asks, in one withActor transaction. No new
// right and no migration: app.origin_work_access says who the caller is to the
// work and app.read_work_export gives its newest version, cut at the submitted
// revision, and writes the teacher's row of the access log. A teacher gets the
// text only when it is the submitted one; before that the answer is
// not_submitted, without the text and without a word of the student's checks.
import type { WithActor } from "../index.ts";
import { readWorkExport } from "../work-export/index.ts";
import { withWork } from "../work-ref/index.ts";

export {
  createSimilarityExclusions,
  type SimilarityExclusionInput,
  type SimilarityExclusionListOutcome,
  type SimilarityExclusionRecord,
  type SimilarityExclusions,
  type SimilarityExclusionSource,
  type SimilarityExclusionWriteOutcome,
} from "./exclusions.ts";
export {
  createSimilaritySettings,
  type SimilaritySettingsOutcome,
  type SimilaritySettingsStore,
} from "./settings.ts";

export type SimilarityWork =
  | {
      readonly status: "ok";
      /** The real id; it goes to the service and never to the answer. */
      readonly workId: string;
      readonly relation: "owner" | "teacher";
      readonly submitted: boolean;
      readonly revision: number;
      readonly body: string;
      readonly savedAt: string;
    }
  | { readonly status: "not_submitted" | "not_found" | "unauthenticated" | "unavailable" };

export type SimilarityWorkReader = (token: string, documentId: string) => Promise<SimilarityWork>;

const ACCESS_SQL = `SELECT is_owner AS "isOwner" FROM app.origin_work_access($1, false)`;

function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

export function createSimilarityWorkReader(withActor: WithActor): SimilarityWorkReader {
  return async (token, documentId) => {
    try {
      return await withWork(withActor, token, documentId, async (tx, { id }) => {
        const access = (await tx.query<{ isOwner: unknown }>(ACCESS_SQL, [id])).rows;
        const isOwner = access[0]?.isOwner;
        if (access.length !== 1 || typeof isOwner !== "boolean") return { status: "unavailable" };
        const source = await readWorkExport(tx, id, null);
        // A work without a saved version has no text to submit or to check.
        if (source.status === "not_found") {
          return { status: isOwner ? "not_found" : "not_submitted" };
        }
        if (source.status !== "found") return { status: "unavailable" };
        const submitted = source.kind === "submitted";
        if (!isOwner && !submitted) return { status: "not_submitted" };
        return {
          status: "ok",
          workId: id,
          relation: isOwner ? "owner" : "teacher",
          submitted,
          revision: source.revision,
          body: source.body,
          savedAt: source.savedAt,
        };
      });
    } catch (error) {
      const code = codeOf(error);
      if (code === "ZD401") return { status: "unauthenticated" };
      if (code === "ZD403" || code === "ZD404") return { status: "not_found" };
      throw error;
    }
  };
}
