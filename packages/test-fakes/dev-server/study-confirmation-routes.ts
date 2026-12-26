import type { Handlers } from "./server.ts";
import type { Account } from "./state.ts";

// IDN-1-SRV: an administrator reads and confirms the study status of a student. Only an
// administrator, never for themself; a person who is no student of the fake reads 404, as the
// server does. No student of the fake has a status from AAI or ISVU, so the read starts at null
// and the 409 of a status they gave does not occur here.
type Confirmed = {
  source: "institution";
  studyLevel: "undergraduate" | "graduate" | "integrated";
  yearOfStudy: number;
  programYears: number;
  recordedAt: string;
  confirmedBy: { personId: string; name: { givenName: string; familyName: string } | null };
};
const CONFIRMED = new WeakMap<object, Map<string, Confirmed>>();

const isStudent = (state: { readonly accounts: readonly Account[] }, userId: string) =>
  state.accounts.some((a) => a.id === userId && a.roles.includes("student"));

export const STUDY_CONFIRMATION_HANDLERS: Handlers = {
  "institution.study-status.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const userId = params.userId.toLowerCase();
    if (!isStudent(state, userId)) return { error: "not_found" };
    return { status: 200, body: { status: CONFIRMED.get(state)?.get(userId) ?? null } };
  },
  "institution.study-status.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const { studyLevel, yearOfStudy, programYears } = body;
    if (yearOfStudy > programYears) return { error: "invalid_input" };
    const userId = params.userId.toLowerCase();
    if (userId === account.id) return { error: "forbidden" };
    if (!isStudent(state, userId)) return { error: "not_found" };
    const kept = CONFIRMED.get(state) ?? new Map<string, Confirmed>();
    CONFIRMED.set(state, kept);
    const before = kept.get(userId);
    const changed =
      before === undefined ||
      before.studyLevel !== studyLevel ||
      before.yearOfStudy !== yearOfStudy ||
      before.programYears !== programYears;
    if (changed) {
      kept.set(userId, {
        source: "institution",
        studyLevel,
        yearOfStudy,
        programYears,
        recordedAt: now.toISOString(),
        confirmedBy: { personId: account.id, name: null },
      });
    }
    return { status: 200, body: { changed } };
  },
};
