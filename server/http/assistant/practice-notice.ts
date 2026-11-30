// The rules and the catalogue version of the assignment version in force, for
// a student of it, from the student's notice (SRV-NG), for the practice
// feedback route (FUN-ASISTENT-POVRATNA-SRV). A request names the catalogue
// version of its assignment (assistant.policy_allows), so it is read here,
// never taken from the client.
import {
  createStudentNoticeReader,
  STUDENT_NOTICE_NOT_FOUND,
  STUDENT_NOTICE_UNAUTHENTICATED,
  type WithActor,
} from "../../database/index.ts";
import {
  AI_POLICIES,
  type AiPolicy,
  type AssignmentRules,
} from "../../external/assistant/index.ts";

export type PracticeNoticeReader = (
  token: string,
  assignmentId: string,
) => Promise<
  | { readonly status: "ok"; readonly rules: AssignmentRules; readonly catalogVersion: number }
  | { readonly status: "unauthenticated" | "not_found" | "unavailable" }
>;

export function practiceNoticeFrom(withActor: WithActor): PracticeNoticeReader {
  const reader = createStudentNoticeReader(withActor);
  return async (token, assignmentId) => {
    const read = await reader.read(token, assignmentId);
    if (!read.ok) {
      if (read.error === STUDENT_NOTICE_UNAUTHENTICATED) return { status: "unauthenticated" };
      if (read.error === STUDENT_NOTICE_NOT_FOUND) return { status: "not_found" };
      return { status: "unavailable" };
    }
    const { aiPolicy, aiPurposes, purposeCatalogVersion } = read.value;
    if (!(AI_POLICIES as readonly string[]).includes(aiPolicy)) return { status: "unavailable" };
    return {
      status: "ok",
      rules: { aiPolicy: aiPolicy as AiPolicy, aiPurposes },
      catalogVersion: purposeCatalogVersion,
    };
  };
}
