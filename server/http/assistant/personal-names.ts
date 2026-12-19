// The names the server knows for an assistant request, masked before the
// provider sees the text (AI-PSEUDONIMIZACIJA-SRV): the caller's own display
// name and, for a request on an assignment, the mentor of the student's
// notice. Read before anything is sent; a failed read sends nothing.
import {
  createMyAccountReader,
  createStudentNoticeReader,
  STUDENT_NOTICE_NOT_FOUND,
  STUDENT_NOTICE_UNAUTHENTICATED,
  type WithActor,
} from "../../database/index.ts";
import { personalNamesOf } from "../../external/assistant/index.ts";

export type PersonalNamesResult =
  | { readonly status: "ok"; readonly names: readonly string[] }
  | { readonly status: "unauthenticated" | "unavailable" };

/** The names for the caller of `token`, and for its assignment when one is named. */
export type PersonalNamesReader = (
  token: string,
  assignmentId: string | null,
) => Promise<PersonalNamesResult>;

/** No name known: the patterns and the names the text labels still apply. */
export const NO_KNOWN_NAMES: PersonalNamesReader = async () => ({ status: "ok", names: [] });

/** The caller's display name (my-account reader). */
export type AccountNameReader = (
  token: string,
) => Promise<
  | { readonly ok: true; readonly value: { readonly displayName: string | null } }
  | { readonly ok: false }
>;

/** The mentor of the student's notice (student-notice reader). */
export type MentorNameReader = {
  read(
    token: string,
    assignmentId: string,
  ): Promise<
    | { readonly ok: true; readonly value: { readonly mentorName: string | null } }
    | { readonly ok: false; readonly error: unknown }
  >;
};

/** The names over the two readers; a failure of either sends nothing. */
export function personalNamesOver(
  account: AccountNameReader,
  notices: MentorNameReader,
): PersonalNamesReader {
  return async (token, assignmentId) => {
    try {
      const me = await account(token);
      if (!me.ok) return { status: "unauthenticated" };
      const values: (string | null)[] = [me.value.displayName];
      if (assignmentId !== null) {
        const notice = await notices.read(token, assignmentId);
        if (notice.ok) values.push(notice.value.mentorName);
        else if (notice.error === STUDENT_NOTICE_UNAUTHENTICATED) {
          return { status: "unauthenticated" };
        } else if (notice.error !== STUDENT_NOTICE_NOT_FOUND) return { status: "unavailable" };
        // Not found: the route's own reads refuse the request; no mentor to add.
      }
      return { status: "ok", names: personalNamesOf(values) };
    } catch {
      return { status: "unavailable" };
    }
  };
}

export function personalNamesFrom(withActor: WithActor): PersonalNamesReader {
  return personalNamesOver(createMyAccountReader(withActor), createStudentNoticeReader(withActor));
}
