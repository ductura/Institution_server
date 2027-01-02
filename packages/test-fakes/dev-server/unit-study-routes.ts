import { UNITS } from "./course-unit-routes.ts";
import type { Handlers } from "./server.ts";
import type { State } from "./state.ts";

// FAK-16-SRV: a student's studies at the fake university's units. No student has one at the start: the
// administrator records it, and the student then asks for a mentor at that unit. One open request or
// mentorship per unit; the requests go on in mentorship-requests.ts like any other.
type Study = {
  studyLevel: "undergraduate" | "graduate" | "integrated";
  yearOfStudy: number;
  programYears: number;
};
type Recorded = { unitId: string; unitName: string; recordedAt: string } & Study;
const RECORDED = new WeakMap<object, Map<string, Recorded[]>>();
const byName = new Intl.Collator("hr");

const studiesOf = (state: State, userId: string): Recorded[] =>
  RECORDED.get(state)?.get(userId) ?? [];
const isStudent = (state: State, userId: string) =>
  state.accounts.some((a) => a.id === userId && a.roles.includes("student"));
const mayAsk = (study: Study) =>
  study.studyLevel === "graduate" || study.yearOfStudy === study.programYears;
/** The student's request at the unit that is open, or became a mentorship. */
const takenAt = (state: State, studentId: string, unitId: string) =>
  state.mentorshipRequests.find(
    (r) =>
      r.studentId === studentId &&
      r.unitId === unitId &&
      (r.state === "requested" || r.state === "approved"),
  );

export const UNIT_STUDY_HANDLERS: Handlers = {
  "institution.unit-studies.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const userId = params.userId.toLowerCase();
    if (!isStudent(state, userId)) return { error: "not_found" };
    return { status: 200, body: { studies: studiesOf(state, userId) } };
  },
  "institution.unit-study.put": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const { study } = body;
    const unit = UNITS.find((u) => u.unitId === params.unitId);
    if (unit === undefined || (study !== null && study.yearOfStudy > study.programYears)) {
      return { error: "invalid_input" };
    }
    const userId = params.userId.toLowerCase();
    if (userId === account.id) return { error: "forbidden" };
    if (!isStudent(state, userId)) return { error: "not_found" };
    const all = studiesOf(state, userId);
    const before = all.find((s) => s.unitId === unit.unitId);
    const changed =
      study === null
        ? before !== undefined
        : before?.studyLevel !== study.studyLevel ||
          before.yearOfStudy !== study.yearOfStudy ||
          before.programYears !== study.programYears;
    if (changed) {
      const kept = RECORDED.get(state) ?? new Map<string, Recorded[]>();
      RECORDED.set(state, kept);
      const rest = all.filter((s) => s !== before);
      if (study !== null) {
        rest.push({
          unitId: unit.unitId,
          unitName: unit.name,
          ...study,
          recordedAt: now.toISOString(),
        });
      }
      kept.set(
        userId,
        rest.sort((a, b) => byName.compare(a.unitName, b.unitName)),
      );
    }
    return { status: 200, body: { changed } };
  },
  "student.studies.get": ({ state, account }) => {
    if (account === null) return { error: "unauthorized" };
    const studies = studiesOf(state, account.id).map(({ recordedAt: _recordedAt, ...study }) => {
      const taken = takenAt(state, account.id, study.unitId);
      return {
        ...study,
        mentorshipEligible: mayAsk(study),
        openRequestId: taken?.state === "requested" ? taken.id : null,
        mentorshipId: taken?.mentorshipId ?? null,
      };
    });
    return { status: 200, body: { studies } };
  },
  "student.study-mentorship-request.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const teacherId = body.teacherId.toLowerCase();
    const teacher = state.accounts.find((a) => a.id === teacherId);
    const study = studiesOf(state, account.id).find((s) => s.unitId === params.unitId);
    if (
      teacher === undefined ||
      teacherId === account.id ||
      !teacher.roles.includes("teacher") ||
      study === undefined ||
      !mayAsk(study)
    ) {
      return { error: "not_found" };
    }
    const busy =
      takenAt(state, account.id, study.unitId) !== undefined ||
      state.mentorshipRequests.some(
        (r) =>
          r.studentId === account.id &&
          r.unitId === undefined &&
          r.workType === body.workType &&
          (r.state === "requested" || r.state === "approved"),
      ) ||
      state.mentorships.some((m) => m.studentId === account.id && m.workType === body.workType);
    if (busy) return { error: "conflict" };
    const id = `b1400000-0000-4000-8000-${String(state.mentorshipRequests.length + 1).padStart(12, "0")}`;
    state.mentorshipRequests.push({
      id,
      studentId: account.id,
      teacherId,
      workType: body.workType,
      unitId: study.unitId,
      state: "requested",
      mentorshipId: null,
      requestedAt: now.toISOString(),
      endedAt: null,
    });
    return { status: 201, body: { requestId: id, state: "requested" } };
  },
  "teacher.mentorship-request-units.get": ({ state, account }) => {
    if (account === null) return { error: "unauthorized" };
    const requests = state.mentorshipRequests.flatMap((r) => {
      const unit = UNITS.find((u) => u.unitId === r.unitId);
      if (unit === undefined || r.teacherId !== account.id || r.state !== "requested") return [];
      return [{ requestId: r.id, unitId: unit.unitId, unitName: unit.name }];
    });
    return { status: 200, body: { requests } };
  },
};
