// PROC-RAZGOVOR-SRV (Ductus#2064): the database port of the suggested
// conversation questions (work.interview-question-suggestions.post). Three
// calls, each one withActor transaction, so the reservation is committed
// before the provider is called and its end after:
//
//   begin(document, provider) assistant.begin_interview_suggestion: the teacher
//                          or mentor of the work (ZD403 is not_found, C-23), the
//                          provider (null is ai_disabled, P6), the institution's
//                          configuration and limits; ai_disabled or
//                          budget_exceeded without a row. The row names the
//                          provider, so the institution's usage puts the cost
//                          under it (NF-O-POTROSNJA-SRV)
//   submittedText(document) the text of the live submission over the existing
//                          RPCs of teacher.work.submitted-version.get:
//                          app.teacher_work_get (a reader of the work, its
//                          state), app.assignment_submissions (the revision)
//                          and collaboration.read_live_state (the text; it
//                          writes the access-log row of submitted_text)
//   finish(request, sent, actual) assistant.finish_interview_suggestion
//
// Nothing of the writing process is read here: no event, time, paste,
// import or record, only the text of the submitted revision (N-2, C-32).
// ZD401 is unauthenticated, ZD403 not_found, anything else unavailable.
import type { WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

export type InterviewSuggestionBegin =
  | { readonly status: "ok"; readonly requestId: string }
  | { readonly status: "ai_disabled" | "budget_exceeded" }
  | { readonly status: "unauthenticated" | "not_found" | "unavailable" };

export type InterviewSubmittedText =
  | {
      readonly status: "ok";
      readonly revision: number;
      readonly body: string;
      readonly hash: string;
    }
  | { readonly status: "not_submitted" | "unauthenticated" | "not_found" | "unavailable" };

export type InterviewSuggestionFinish = {
  readonly status: "ok" | "unauthenticated" | "not_found" | "unavailable";
};

export type InterviewQuestionSuggestions = {
  begin(
    token: string,
    documentId: string,
    providerId: string | null,
  ): Promise<InterviewSuggestionBegin>;
  submittedText(token: string, documentId: string): Promise<InterviewSubmittedText>;
  finish(
    token: string,
    requestId: string,
    sent: boolean,
    actualMicro: bigint | null,
  ): Promise<InterviewSuggestionFinish>;
};

const BEGIN_SQL =
  "SELECT request_id::text AS request_id, reason FROM assistant.begin_interview_suggestion($1, $2)";
const FINISH_SQL =
  "SELECT assistant.finish_interview_suggestion($1::uuid, $2, $3::bigint) AS state";
const WORK_SQL =
  "SELECT assignment_id::text AS assignment_id, student_id::text AS student_id, state FROM app.teacher_work_get($1)";
const SUBMISSION_SQL =
  "SELECT submitted, revision::text AS revision FROM app.assignment_submissions($1::uuid) WHERE student_id = $2::uuid";
const TEXT_SQL = "SELECT outcome, content_hash, body FROM collaboration.read_live_state($1, NULL)";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;
const REVISION = /^[0-9]{1,15}$/;

const NOT_FOUND = { status: "not_found" } as const;
const UNAVAILABLE = { status: "unavailable" } as const;

function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

function refusal(thrown: unknown): {
  readonly status: "unauthenticated" | "not_found" | "unavailable";
} {
  const code = codeOf(thrown);
  if (code === "ZD401") return { status: "unauthenticated" };
  if (code === "ZD403") return NOT_FOUND;
  return UNAVAILABLE;
}

export function createInterviewQuestionSuggestions(
  withActor: WithActor,
): InterviewQuestionSuggestions {
  return {
    async begin(token, documentId, providerId) {
      try {
        return await withWork(
          withActor,
          token,
          documentId,
          async (tx, { id }): Promise<InterviewSuggestionBegin> => {
            const rows = (await tx.query<Record<string, unknown>>(BEGIN_SQL, [id, providerId]))
              .rows;
            if (rows.length !== 1) return UNAVAILABLE;
            const row = rows[0]!;
            if (row.reason === "ai_disabled" || row.reason === "budget_exceeded") {
              return row.request_id === null ? { status: row.reason } : UNAVAILABLE;
            }
            if (
              row.reason !== null ||
              typeof row.request_id !== "string" ||
              !UUID.test(row.request_id)
            ) {
              return UNAVAILABLE;
            }
            return { status: "ok", requestId: row.request_id };
          },
        );
      } catch (thrown) {
        return refusal(thrown);
      }
    },

    async submittedText(token, documentId) {
      try {
        return await withWork(
          withActor,
          token,
          documentId,
          async (tx, { id }): Promise<InterviewSubmittedText> => {
            const works = (await tx.query<Record<string, unknown>>(WORK_SQL, [id])).rows;
            if (works.length === 0) return NOT_FOUND;
            const work = works[0];
            if (
              works.length !== 1 ||
              typeof work?.assignment_id !== "string" ||
              !UUID.test(work.assignment_id) ||
              typeof work.student_id !== "string" ||
              !UUID.test(work.student_id)
            ) {
              return UNAVAILABLE;
            }
            if (work.state === "nije_predano") return { status: "not_submitted" };
            const submissionOf = async () =>
              (
                await tx.query<Record<string, unknown>>(SUBMISSION_SQL, [
                  work.assignment_id,
                  work.student_id,
                ])
              ).rows;
            const before = await submissionOf();
            if (before.length !== 1) return UNAVAILABLE;
            if (before[0]!.submitted !== true) return { status: "not_submitted" };
            const revision = before[0]!.revision;
            if (typeof revision !== "string" || !REVISION.test(revision)) return UNAVAILABLE;

            const texts = (await tx.query<Record<string, unknown>>(TEXT_SQL, [id])).rows;
            if (texts.length !== 1) return UNAVAILABLE;
            const text = texts[0]!;
            if (text.outcome !== "submitted") {
              return text.outcome === "unavailable" ? UNAVAILABLE : { status: "not_submitted" };
            }
            if (
              typeof text.body !== "string" ||
              typeof text.content_hash !== "string" ||
              !HASH.test(text.content_hash)
            ) {
              return UNAVAILABLE;
            }
            // READ COMMITTED: the same live revision after the read means the
            // text read is that revision's (as teacher-submitted-version).
            const after = await submissionOf();
            if (after.length !== 1) return UNAVAILABLE;
            if (after[0]!.submitted !== true || after[0]!.revision !== revision) {
              return { status: "not_submitted" };
            }
            return {
              status: "ok",
              revision: Number(revision),
              body: text.body,
              hash: text.content_hash,
            };
          },
        );
      } catch (thrown) {
        return refusal(thrown);
      }
    },

    async finish(token, requestId, sent, actualMicro) {
      try {
        return await withActor(token, async (tx): Promise<InterviewSuggestionFinish> => {
          const rows = (
            await tx.query<Record<string, unknown>>(FINISH_SQL, [
              requestId,
              sent,
              actualMicro === null ? null : actualMicro.toString(),
            ])
          ).rows;
          const state = rows[0]?.state;
          return rows.length === 1 && (state === "settled" || state === "released")
            ? { status: "ok" }
            : UNAVAILABLE;
        });
      } catch (thrown) {
        return refusal(thrown);
      }
    },
  };
}
