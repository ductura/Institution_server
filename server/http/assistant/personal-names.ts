// The names the server knows for an assistant request, masked before the
// provider sees the text (AI-PSEUDONIMIZACIJA-SRV): the caller's own display
// name and, for a request on an assignment, the mentor of the student's
// notice; for a teacher's request on one work, the caller's name and the
// student who wrote the work. Read before anything is sent; a failed read
// sends nothing.
import {
  createMyAccountReader,
  createStudentNoticeReader,
  createTeacherWork,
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

/** The names for the caller of `token` and the author of the work `documentId`. */
export type WorkNamesReader = (token: string, documentId: string) => Promise<PersonalNamesResult>;

/** The student who wrote the work (teacher-work reader, app.teacher_work_get). */
export type WorkStudentNameReader = {
  get(
    token: string,
    documentId: string,
  ): Promise<
    | { readonly status: "ok"; readonly work: { readonly studentName: string | null } }
    | { readonly status: "unauthenticated" | "not_found" | "unavailable" }
  >;
};

/**
 * The caller's name and the author of the work. The route reads the work's
 * submitted text over the same relation first, so a work it may not read here
 * is a failure, never a text sent without its author's name.
 */
export function workNamesOver(
  account: AccountNameReader,
  works: WorkStudentNameReader,
): WorkNamesReader {
  return async (token, documentId) => {
    try {
      const me = await account(token);
      if (!me.ok) return { status: "unauthenticated" };
      const work = await works.get(token, documentId);
      if (work.status === "unauthenticated") return { status: "unauthenticated" };
      if (work.status !== "ok") return { status: "unavailable" };
      return {
        status: "ok",
        names: personalNamesOf([me.value.displayName, work.work.studentName]),
      };
    } catch {
      return { status: "unavailable" };
    }
  };
}

export function workNamesFrom(withActor: WithActor): WorkNamesReader {
  // The name is masked before the provider sees the text, so it is read even while the
  // assignment is graded anonymously (ANON-OCJENJIVANJE-SRV); it is never shown from here.
  return workNamesOver(
    createMyAccountReader(withActor),
    createTeacherWork(withActor, { anonymousGrading: "keep" }),
  );
}
