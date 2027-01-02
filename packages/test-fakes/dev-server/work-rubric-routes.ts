import type { Operations } from "../../contracts/index.ts";

import { noteGrade } from "./grade-notification-routes.ts";
import { latestRubricDefinition, latestRubricIds } from "./assignment-rubric-routes.ts";
import { hidesNames } from "./anonymous-grading-routes.ts";
import { requestKeyOf } from "./request-key.ts";
import type { Handlers } from "./server.ts";
import { storedPassingRules } from "./teacher-course-passing-rules-routes.ts";
import { taughtWork } from "./teacher-routes.ts";
import { courseOfWork, teachesCourse, visibleStudents, type Account, type State } from "./state.ts";

// SRV-V17-RUBRIC-LEVEL: the teacher's marks of a level per rubric criterion on the dev fake
// server. Only a teacher of the work reads and writes her own marks, bound to the latest rubric
// version (version 0 and the six default criteria while none is set); a student, another teacher,
// an unknown work and a criterion outside the latest version read the same 404. The real rules
// are 20261219270000_work_rubric_level.sql.
type Mark = { level: 0 | 1 | 2 | null; note: string | null };

// Keyed by the assignments array, which a reset of the state replaces (the State object itself is kept).
const marks = new WeakMap<object, Map<string, Mark>>();

// STUDIO-07-SRV: the teacher's own linked passages and reasoned examples per criterion, bound to
// the latest rubric version like the marks above. The real rules are
// 20261224020000_work_rubric_aid.sql.
type Aid = {
  passages: string[];
  examples: Operations["teacher.work-rubric-examples.put"]["success"]["body"]["examples"];
};
const aids = new WeakMap<object, Map<string, Aid>>();
type Publication = NonNullable<
  Operations["student.exercise-rubric-publication.get"]["success"]["body"]["publication"]
>;
const publications = new WeakMap<object, Map<string, Publication>>();

// NF-N-OBRAZ-SRV: publications of a graded work, oldest first; the last one is the latest. The
// real rules are 20261222020000_assessment_publication.sql.
type Assessment = NonNullable<
  Operations["student.assessment-publication.get"]["success"]["body"]["publication"]
>;
const assessments = new WeakMap<object, Map<string, Assessment[]>>();

/** NF-N-PRIGOVOR-SRV: the publications of a work, oldest first; the last one is the latest. */
export const assessmentPublicationsOf = (state: State, documentId: string): readonly Assessment[] =>
  assessments.get(state.assignments)?.get(documentId) ?? [];

/**
 * NF-N-PRIGOVOR-SRV: for the dev fake's scenarios, a publication of a work as its teacher made
 * it (the first one, or a correction of the latest), with a given id and time.
 */
export function seedAssessmentPublication(
  state: State,
  documentId: string,
  id: string,
  publishedAt: string,
): void {
  const rows = assessments.get(state.assignments) ?? new Map<string, Assessment[]>();
  const chain = rows.get(documentId) ?? [];
  rows.set(documentId, [
    ...chain,
    {
      id,
      rubricVersion: 0,
      selectedLevels: [{ criterionId: "sources", level: 1 }],
      feedback: "Obrazloženje.",
      replaces: chain.at(-1)?.id ?? null,
      publishedAt,
      criteria: null,
    },
  ]);
  assessments.set(state.assignments, rows);
}

const FEEDBACK_BIDI = /[\u202A-\u202E\u2066-\u2069]/u;
function badFeedback(feedback: string | null): boolean {
  return (
    feedback !== null &&
    (feedback.trim() === "" ||
      feedback !== feedback.normalize("NFC") ||
      /\p{Cc}/u.test(feedback.replace(/[\n\t]/gu, "")) ||
      FEEDBACK_BIDI.test(feedback))
  );
}

// NF-N-OCJENA-SRV: the working grade of a graded work, oldest entry first; never the official
// grade (ISVU). The real rules are 20261222040000_work_grade.sql.
type GradeEntry = Operations["teacher.work-grade.get"]["success"]["body"]["history"][number];
const grades = new WeakMap<object, Map<string, GradeEntry[]>>();
/** The published grades of a work, oldest first (OC-83: the grade record reads them too). */
export const publishedGradesOf = (state: State, documentId: string): readonly GradeEntry[] =>
  (grades.get(state.assignments)?.get(documentId) ?? []).filter(({ published }) => published);

// OCJ-BODOVI-SRV: points next to the grade, as 20261222250000_work_grade_points.sql bounds them.
type Points = { value: number; max: number } | null;
const tenths = (x: number) =>
  Number.isFinite(x) && Math.abs(Math.round(x * 10) - x * 10) < 1e-6 ? Math.round(x * 10) : null;
/** The points in tenths checked, or undefined when not 0 to 1000 in tenths, value above max. */
function checkedPoints(points: Points): Points | undefined {
  if (points === null) return null;
  const value = tenths(points.value);
  const max = tenths(points.max);
  if (value === null || max === null || value < 0 || max <= 0 || max > 10000 || value > max) {
    return undefined;
  }
  return { value: value / 10, max: max / 10 };
}
const samePoints = (a: Points, b: Points) =>
  a === null || b === null ? a === b : a.value === b.value && a.max === b.max;
/** A change of the grade, or of points already written (the first points need no reason). */
const changes = (entry: GradeEntry | undefined, grade: string, points: Points) =>
  entry !== undefined &&
  (entry.grade !== grade ||
    ((entry.points ?? null) !== null && !samePoints(entry.points ?? null, points)));

function teacherGrade(history: readonly GradeEntry[]) {
  return {
    official: false as const,
    current: history.at(-1) ?? null,
    shown: history.findLast(({ published }) => published) ?? null,
    history: [...history],
  };
}

/** The grades the course of the work allows: its passing rules' scale, or 1 to 5. */
function gradeScale(state: State, documentId: string): readonly string[] {
  const work = state.works.find((w) => w.documentId === documentId);
  const course = work === undefined ? undefined : courseOfWork(state, work);
  const scale = course === undefined ? null : storedPassingRules(state, course.id)?.gradeScale;
  const named = (scale ?? []).flatMap((band) =>
    band !== null && typeof band === "object" && "grade" in band && typeof band.grade === "string"
      ? [band.grade]
      : [],
  );
  return named.length > 0 ? named : ["1", "2", "3", "4", "5"];
}

/** A graded (not practice) work the account teaches, or undefined. */
function gradedWork(state: State, account: Parameters<typeof taughtWork>[1], documentId: string) {
  const work = state.works.find((w) => w.documentId === documentId);
  const assignment = state.assignments.find(({ id }) => id === work?.assignmentId);
  return work === undefined ||
    assignment === undefined ||
    assignment.content.isPractice === true ||
    !taughtWork(state, account, documentId)
    ? undefined
    : work;
}

type AssessmentOutcome =
  | { readonly error: "forbidden" | "conflict" | "invalid_input" }
  | { readonly publication: Omit<Assessment, "criteria">; readonly created: boolean };

/** What a teacher's answer names of a stored publication (the student's read has more fields). */
const teacherPublication = ({
  id,
  rubricVersion,
  selectedLevels,
  feedback,
  replaces,
  publishedAt,
  criterionExplanations,
}: Assessment) => ({
  id,
  rubricVersion,
  selectedLevels,
  feedback,
  replaces,
  publishedAt,
  ...(criterionExplanations === undefined ? {} : { criterionExplanations }),
});

/** One work of a graded, submitted assignment that the account teaches; appends a correction. */
function publishAssessment(
  state: State,
  account: Parameters<typeof taughtWork>[1],
  documentId: string,
  rubricVersion: number,
  levels: readonly { criterionId: string; level: 0 | 1 | 2 }[],
  feedback: string | null,
  expectedPublicationId?: string | null,
  // OC-8: the texts for single criteria, and whether a criterion without a level is refused.
  explanations: NonNullable<Assessment["criterionExplanations"]> = [],
  allAssessed = false,
): AssessmentOutcome {
  const work = state.works.find((w) => w.documentId === documentId);
  const assignment = state.assignments.find(({ id }) => id === work?.assignmentId);
  if (
    work === undefined ||
    assignment === undefined ||
    assignment.content.isPractice === true ||
    !taughtWork(state, account, documentId)
  ) {
    return { error: "forbidden" };
  }
  const { version, ids } = latestRubricIds(state, assignment.id);
  const byId = new Map(levels.map(({ criterionId, level }) => [criterionId, level]));
  const texts = new Map(explanations.map((entry) => [entry.criterionId, entry]));
  if (
    byId.size !== levels.length ||
    [...byId.keys()].some((id) => !ids.includes(id)) ||
    texts.size !== explanations.length ||
    explanations.some(
      ({ criterionId, explanation, notApplicable }) =>
        !ids.includes(criterionId) ||
        badFeedback(explanation) ||
        (notApplicable && byId.has(criterionId)),
    ) ||
    (byId.size === 0 && feedback === null && texts.size === 0) ||
    badFeedback(feedback)
  ) {
    return { error: "invalid_input" };
  }
  if (work.state !== "submitted" || rubricVersion !== version) return { error: "conflict" };
  if (allAssessed && ids.some((id) => !byId.has(id) && texts.get(id)?.notApplicable !== true)) {
    return { error: "invalid_input" };
  }
  const criterionExplanations = ids.flatMap((id) => texts.get(id) ?? []);
  const selectedLevels = ids.flatMap((criterionId) => {
    const level = byId.get(criterionId);
    return level === undefined ? [] : [{ criterionId, level }];
  });
  const rows = assessments.get(state.assignments) ?? new Map<string, Assessment[]>();
  const chain = rows.get(documentId) ?? [];
  const latest = chain.at(-1);
  if (
    latest !== undefined &&
    latest.rubricVersion === version &&
    latest.feedback === feedback &&
    JSON.stringify(latest.selectedLevels) === JSON.stringify(selectedLevels) &&
    JSON.stringify(latest.criterionExplanations ?? []) === JSON.stringify(criterionExplanations)
  ) {
    return { publication: teacherPublication(latest), created: false };
  }
  // ARH-S9b: only a new publication is compared with the one the teacher was shown.
  if (expectedPublicationId !== undefined && expectedPublicationId !== (latest?.id ?? null)) {
    return { error: "conflict" };
  }
  const publication = {
    id: crypto.randomUUID(),
    rubricVersion: version,
    selectedLevels,
    feedback,
    replaces: latest?.id ?? null,
    publishedAt: new Date().toISOString(),
    ...(criterionExplanations.length === 0 ? {} : { criterionExplanations }),
  };
  rows.set(documentId, [
    ...chain,
    { ...publication, criteria: latestRubricDefinition(state, assignment.id)?.criteria ?? null },
  ]);
  assessments.set(state.assignments, rows);
  return { publication, created: true };
}

const keyOf = (accountId: string, documentId: string, version: number, criterionId: string) =>
  `${accountId}:${documentId}:${version}:${criterionId}`;

function assignmentOfWork(state: State, documentId: string): string | undefined {
  return state.works.find((work) => work.documentId === documentId)?.assignmentId;
}

/** The submission the teacher sees now; null while the work is not submitted. */
export function liveSubmission(state: State, documentId: string): string | null {
  const work = state.works.find((entry) => entry.documentId === documentId);
  return work?.state === "submitted"
    ? (work.submissionReceipt?.payload.submissionId ?? null)
    : null;
}

/** The optional check: a request without the field carries undefined and is not checked. */
export function submissionChanged(
  state: State,
  documentId: string,
  expected: string | null | undefined,
): boolean {
  return expected !== undefined && expected !== liveSubmission(state, documentId);
}

function saveMark(
  state: State,
  account: Account | null,
  params: { documentId: string; criterionId: string },
  body: Mark,
) {
  if (account === null) return { error: "unauthorized" as const };
  const assignmentId = assignmentOfWork(state, params.documentId);
  if (assignmentId === undefined || !taughtWork(state, account, params.documentId)) {
    return { error: "not_found" as const };
  }
  const { version, ids } = latestRubricIds(state, assignmentId);
  if (!ids.includes(params.criterionId)) return { error: "not_found" as const };
  if (body.note !== null && body.note.trim() === "") return { error: "invalid_input" as const };
  const all = marks.get(state.assignments) ?? new Map<string, Mark>();
  const key = keyOf(account.id, params.documentId, version, params.criterionId);
  if (body.level === null && body.note === null) all.delete(key);
  else all.set(key, { level: body.level, note: body.note });
  marks.set(state.assignments, all);
  return {
    status: 200 as const,
    body: { criterionId: params.criterionId, level: body.level, note: body.note },
  };
}

function savePassages(
  state: State,
  account: Account | null,
  params: { documentId: string; criterionId: string },
  body: Operations["teacher.work-rubric-passages.put"]["body"],
) {
  if (account === null) return { error: "unauthorized" as const };
  const assignmentId = assignmentOfWork(state, params.documentId);
  if (assignmentId === undefined || !taughtWork(state, account, params.documentId)) {
    return { error: "not_found" as const };
  }
  const { version, ids } = latestRubricIds(state, assignmentId);
  if (!ids.includes(params.criterionId)) return { error: "not_found" as const };
  if (new Set(body.passages).size !== body.passages.length)
    return { error: "invalid_input" as const };
  const all = aids.get(state.assignments) ?? new Map<string, Aid>();
  const key = keyOf(account.id, params.documentId, version, params.criterionId);
  const aid = { passages: [...body.passages], examples: all.get(key)?.examples ?? [] };
  if (aid.passages.length === 0 && aid.examples.length === 0) all.delete(key);
  else all.set(key, aid);
  aids.set(state.assignments, all);
  return { status: 200 as const, body: { criterionId: params.criterionId, ...aid } };
}

function saveExamples(
  state: State,
  account: Account | null,
  params: { documentId: string; criterionId: string },
  body: Operations["teacher.work-rubric-examples.put"]["body"],
) {
  if (account === null) return { error: "unauthorized" as const };
  const assignmentId = assignmentOfWork(state, params.documentId);
  if (assignmentId === undefined || !taughtWork(state, account, params.documentId)) {
    return { error: "not_found" as const };
  }
  const { version, ids } = latestRubricIds(state, assignmentId);
  if (!ids.includes(params.criterionId)) return { error: "not_found" as const };
  if (
    body.examples.some(({ title, text, why }) => [title, text, why].some((x) => x.trim() === ""))
  ) {
    return { error: "invalid_input" as const };
  }
  const all = aids.get(state.assignments) ?? new Map<string, Aid>();
  const key = keyOf(account.id, params.documentId, version, params.criterionId);
  const aid = {
    passages: all.get(key)?.passages ?? [],
    examples: body.examples.map((e) => ({ ...e })),
  };
  if (aid.passages.length === 0 && aid.examples.length === 0) all.delete(key);
  else all.set(key, aid);
  aids.set(state.assignments, all);
  return { status: 200 as const, body: { criterionId: params.criterionId, ...aid } };
}

/** The latest published grade of a work, as the student's list of works names it. */
export function publishedGradeOf(state: State, documentId: string) {
  const shown = (grades.get(state.assignments)?.get(documentId) ?? []).findLast(
    ({ published }) => published,
  );
  if (shown === undefined) return null;
  const { grade, points, recordedAt } = shown;
  return { official: false as const, grade, points: points ?? null, publishedAt: recordedAt };
}

/** The account's own marks of a work in the latest rubric version, an unmarked criterion with nulls. */
export function marksOf(
  state: State,
  accountId: string,
  documentId: string,
  assignmentId: string,
): Operations["teacher.work-rubric.get"]["success"]["body"] {
  const { version, ids } = latestRubricIds(state, assignmentId);
  const stored = marks.get(state.assignments);
  return {
    rubricVersion: version,
    marks: ids.map((criterionId) => {
      const mark = stored?.get(keyOf(accountId, documentId, version, criterionId));
      return { criterionId, level: mark?.level ?? null, note: mark?.note ?? null };
    }),
  };
}

export const WORK_RUBRIC_HANDLERS: Handlers = {
  "teacher.work-rubric.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignmentId = assignmentOfWork(state, params.documentId);
    if (assignmentId === undefined || !taughtWork(state, account, params.documentId)) {
      return { error: "not_found" };
    }
    return { status: 200, body: marksOf(state, account.id, params.documentId, assignmentId) };
  },
  "teacher.work-rubric-mark.put": ({ state, account, params, body }) =>
    saveMark(state, account, params, body),
  "teacher.work-rubric-mark-for-submission.put": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const { documentId, criterionId } = params;
    if (!taughtWork(state, account, documentId)) return { error: "not_found" };
    if (body.note !== null && body.note.trim() === "") return { error: "invalid_input" };
    const expected = body.expectedSubmissionId.toLowerCase();
    const action = "teacher.work-rubric-mark-for-submission.put";
    const content = [documentId, criterionId, expected, body.level, body.note];
    const key = requestKeyOf(state, account.id, action, body.requestKey, content);
    if (key.use === "other") return { error: "conflict" };
    if (key.use === "repeat") {
      const { version, ids } = latestRubricIds(state, assignmentOfWork(state, documentId)!);
      if (!ids.includes(criterionId)) return { error: "not_found" };
      const mark = marks
        .get(state.assignments)
        ?.get(keyOf(account.id, documentId, version, criterionId));
      return {
        status: 200,
        body: { criterionId, level: mark?.level ?? null, note: mark?.note ?? null },
      };
    }
    if (expected !== liveSubmission(state, documentId)) return { error: "conflict" };
    const saved = saveMark(state, account, params, body);
    if ("status" in saved) key.remember();
    return saved;
  },
  "teacher.work-rubric-mark-for-draft.put": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    if (!taughtWork(state, account, params.documentId)) return { error: "not_found" };
    const work = state.works.find((entry) => entry.documentId === params.documentId);
    if (work?.state === "submitted") return { error: "conflict" };
    return saveMark(state, account, params, body);
  },
  "teacher.work-rubric-aids.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignmentId = assignmentOfWork(state, params.documentId);
    if (assignmentId === undefined || !taughtWork(state, account, params.documentId)) {
      return { error: "not_found" };
    }
    const { version, ids } = latestRubricIds(state, assignmentId);
    const stored = aids.get(state.assignments);
    return {
      status: 200,
      body: {
        rubricVersion: version,
        criteria: ids.map((criterionId) => {
          const aid = stored?.get(keyOf(account.id, params.documentId, version, criterionId));
          return { criterionId, passages: aid?.passages ?? [], examples: aid?.examples ?? [] };
        }),
      },
    };
  },
  "teacher.work-rubric-passages.put": ({ state, account, params, body }) =>
    savePassages(state, account, params, body),
  "teacher.work-rubric-passages-for-submission.put": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    if (!taughtWork(state, account, params.documentId)) return { error: "not_found" };
    if (submissionChanged(state, params.documentId, body.expectedSubmissionId)) {
      return { error: "conflict" };
    }
    return savePassages(state, account, params, body);
  },
  "teacher.work-rubric-passages-for-version.put": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    if (!taughtWork(state, account, params.documentId)) return { error: "not_found" };
    const assignmentId = assignmentOfWork(state, params.documentId);
    if (assignmentId === undefined) return { error: "not_found" };
    if (latestRubricIds(state, assignmentId).version !== body.expectedRubricVersion)
      return { error: "conflict" };
    if (submissionChanged(state, params.documentId, body.expectedSubmissionId)) {
      return { error: "conflict" };
    }
    return savePassages(state, account, params, body);
  },
  "teacher.work-rubric-examples.put": ({ state, account, params, body }) =>
    saveExamples(state, account, params, body),
  "teacher.work-rubric-examples-for-submission.put": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    if (!taughtWork(state, account, params.documentId)) return { error: "not_found" };
    if (submissionChanged(state, params.documentId, body.expectedSubmissionId)) {
      return { error: "conflict" };
    }
    return saveExamples(state, account, params, body);
  },
  "teacher.exercise-rubric-definition.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignmentId = assignmentOfWork(state, params.documentId);
    const assignment = state.assignments.find(({ id }) => id === assignmentId);
    if (assignment?.content.isPractice !== true || !taughtWork(state, account, params.documentId)) {
      return { error: "not_found" };
    }
    const definition = latestRubricDefinition(state, assignment.id);
    return { status: 200, body: definition ?? { version: 0, criteria: [] } };
  },
  "teacher.exercise-rubric-publication.put": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find(({ documentId }) => documentId === params.documentId);
    const assignment = state.assignments.find(({ id }) => id === work?.assignmentId);
    const course = work === undefined ? undefined : courseOfWork(state, work);
    if (
      assignment?.content.isPractice !== true ||
      course === undefined ||
      !teachesCourse(course, account) ||
      !taughtWork(state, account, params.documentId)
    ) {
      return { error: "not_found" };
    }
    if (submissionChanged(state, params.documentId, body.expectedSubmissionId)) {
      return { error: "conflict" };
    }
    const { version, ids } = latestRubricIds(state, assignment.id);
    if (body.rubricVersion !== version) return { error: "conflict" };
    const feedback = body.feedback;
    const byId = new Map(body.selectedLevels.map(({ criterionId, level }) => [criterionId, level]));
    if (
      byId.size !== body.selectedLevels.length ||
      [...byId.keys()].some((id) => !ids.includes(id)) ||
      (byId.size === 0 && feedback === null) ||
      (feedback !== null &&
        (feedback.trim() === "" ||
          feedback !== feedback.normalize("NFC") ||
          /\p{Cc}/u.test(feedback.replace(/[\n\t]/gu, "")) ||
          /[\u202A-\u202E\u2066-\u2069]/u.test(feedback)))
    )
      return { error: "invalid_input" };
    const selectedLevels = ids.flatMap((criterionId) => {
      const level = byId.get(criterionId);
      return level === undefined ? [] : [{ criterionId, level }];
    });
    const rows = publications.get(state.assignments) ?? new Map<string, Publication>();
    const old = rows.get(params.documentId);
    const replay =
      old?.rubricVersion === version &&
      old.feedback === feedback &&
      JSON.stringify(old.selectedLevels) === JSON.stringify(selectedLevels);
    const publishedAt = replay ? old.publishedAt : new Date().toISOString();
    const result = { rubricVersion: version, selectedLevels, feedback, publishedAt };
    rows.set(params.documentId, {
      ...result,
      criteria: latestRubricDefinition(state, assignment.id)?.criteria ?? null,
    });
    publications.set(state.assignments, rows);
    return { status: 200, body: result };
  },
  "student.exercise-rubric-publication.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find(({ documentId }) => documentId === params.documentId);
    const assignment = state.assignments.find(({ id }) => id === work?.assignmentId);
    const course = work === undefined ? undefined : courseOfWork(state, work);
    if (
      work?.studentId !== account.id ||
      assignment?.content.isPractice !== true ||
      course?.studentIds.includes(account.id) !== true
    )
      return { error: "not_found" };
    return {
      status: 200,
      body: { publication: publications.get(state.assignments)?.get(params.documentId) ?? null },
    };
  },
  "teacher.assessment-publication.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    if (!taughtWork(state, account, params.documentId)) return { error: "forbidden" };
    const key = requestKeyOf(
      state,
      account.id,
      "teacher.assessment-publication.post",
      body.requestKey,
      [
        params.documentId,
        body.expectedSubmissionId !== undefined,
        body.expectedSubmissionId ?? null,
        body.expectedPublicationId !== undefined,
        body.expectedPublicationId ?? null,
        body.rubricVersion,
        body.selectedLevels,
        body.feedback,
        body.criterionExplanations ?? [],
      ],
    );
    if (key.use === "other") return { error: "conflict" };
    if (key.use === "repeat") {
      const first = assessmentPublicationsOf(state, params.documentId).find(
        ({ id }) => id === key.outcomeId,
      );
      if (first === undefined) return { error: "unavailable" };
      return { status: 200, body: teacherPublication(first) };
    }
    if (submissionChanged(state, params.documentId, body.expectedSubmissionId))
      return { error: "conflict" };
    const outcome = publishAssessment(
      state,
      account,
      params.documentId,
      body.rubricVersion,
      body.selectedLevels,
      body.feedback,
      body.expectedPublicationId,
      body.criterionExplanations,
      body.unassessedConfirmed === false,
    );
    if ("error" in outcome) return { error: outcome.error };
    key.remember(outcome.publication.id);
    return { status: 200, body: outcome.publication };
  },
  "teacher.assessment-publications.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const ids = body.works.map(({ documentId }) => documentId);
    if (
      new Set(ids).size !== ids.length ||
      (body.expectedSubmissionIds !== undefined &&
        body.expectedSubmissionIds.length !== ids.length) ||
      body.works.some(({ feedback }) => badFeedback(feedback))
    )
      return { error: "invalid_input" };
    if (
      body.works.some(
        ({ documentId }) => assignmentOfWork(state, documentId) !== params.assignmentId,
      )
    )
      return { error: "forbidden" };
    if (!ids.every((documentId) => taughtWork(state, account, documentId)))
      return { error: "forbidden" };
    // ARH-S9b: a repeat writes nothing and answers with what the student reads now.
    const key = requestKeyOf(
      state,
      account.id,
      "teacher.assessment-publications.post",
      body.requestKey,
      [params.assignmentId, body.rubricVersion, body.works, body.expectedSubmissionIds ?? "none"],
    );
    if (key.use === "other") return { error: "conflict" };
    if (key.use === "repeat") {
      const latest = assessments.get(state.assignments);
      const publications = ids.map((documentId) => ({
        documentId,
        created: false,
        publication: teacherPublication(latest!.get(documentId)!.at(-1)!),
      }));
      return { status: 200, body: { publications } };
    }
    if (body.expectedSubmissionIds?.some((id, at) => id !== liveSubmission(state, ids[at]!)))
      return { error: "conflict" };
    // All or none: the drafts are checked before anything is stored.
    const saved = assessments.get(state.assignments);
    const before = saved === undefined ? undefined : new Map(saved);
    const stored = marks.get(state.assignments);
    const publications = [];
    for (const { documentId, feedback } of body.works) {
      const levels = latestRubricIds(state, params.assignmentId).ids.flatMap((criterionId) => {
        const level = stored?.get(
          keyOf(account.id, documentId, body.rubricVersion, criterionId),
        )?.level;
        return level === undefined || level === null ? [] : [{ criterionId, level }];
      });
      const outcome = publishAssessment(
        state,
        account,
        documentId,
        body.rubricVersion,
        levels,
        feedback,
      );
      if ("error" in outcome) {
        if (before === undefined) assessments.delete(state.assignments);
        else assessments.set(state.assignments, before);
        return { error: outcome.error };
      }
      publications.push({ documentId, ...outcome });
    }
    key.remember();
    return { status: 200, body: { publications } };
  },
  "student.assessment-publication.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find(({ documentId }) => documentId === params.documentId);
    const assignment = state.assignments.find(({ id }) => id === work?.assignmentId);
    const course = work === undefined ? undefined : courseOfWork(state, work);
    if (
      work?.studentId !== account.id ||
      assignment === undefined ||
      assignment.content.isPractice === true ||
      course?.studentIds.includes(account.id) !== true
    )
      return { error: "not_found" };
    return {
      status: 200,
      body: {
        publication: assessments.get(state.assignments)?.get(params.documentId)?.at(-1) ?? null,
      },
    };
  },
  "teacher.work-grade.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    if (gradedWork(state, account, params.documentId) === undefined) return { error: "not_found" };
    return {
      status: 200,
      body: teacherGrade(grades.get(state.assignments)?.get(params.documentId) ?? []),
    };
  },
  // SRV-OCJENE-KOLEGIJ-POPIS: the latest grade of each graded work of the course the account may
  // see, by the students' names; an assignment graded anonymously is named and left out.
  "teacher.course-work-grades.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const course = state.courses.find(({ id }) => id === params.courseId.toLowerCase());
    if (course === undefined || !teachesCourse(course, account)) return { error: "not_found" };
    const whole = course.holderId === account.id || course.teacherIds?.includes(account.id);
    const visible = visibleStudents(course, account);
    const assignments = state.assignments.filter(({ courseId }) => courseId === course.id);
    const hidden = assignments.filter(({ id }) => hidesNames(state, id)).map(({ id }) => id);
    const rows = state.works.flatMap(({ assignmentId, documentId, studentId }) => {
      const assignment = assignments.find(({ id }) => id === assignmentId);
      const latest = grades.get(state.assignments)?.get(documentId)?.at(-1);
      const student = state.accounts.find(({ id }) => id === studentId);
      if (
        student === undefined ||
        assignment === undefined ||
        latest === undefined ||
        hidden.includes(assignmentId) ||
        !visible.includes(studentId)
      ) {
        return [];
      }
      const group = course.groups.find(({ studentIds }) => studentIds.includes(studentId));
      return [
        {
          assignmentId,
          assignmentTitle: whole === true ? assignment.content.title : null,
          documentId,
          studentId,
          givenName: student.givenName,
          familyName: student.familyName,
          groupName: group?.name ?? null,
          grade: latest.grade,
          points: latest.points ?? null,
          published: latest.published,
          recordedAt: latest.recordedAt,
        },
      ];
    });
    rows.sort(
      (a, b) =>
        a.familyName.localeCompare(b.familyName, "hr") ||
        a.givenName.localeCompare(b.givenName, "hr"),
    );
    return {
      status: 200,
      body: { official: false, grades: rows, anonymousAssignmentIds: hidden.sort() },
    };
  },
  "teacher.work-grade.put": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const work = gradedWork(state, account, params.documentId);
    if (work === undefined) return { error: "forbidden" };
    if (badFeedback(body.reason) || !gradeScale(state, params.documentId).includes(body.grade)) {
      return { error: "invalid_input" };
    }
    const sent = body.points === undefined ? null : checkedPoints(body.points);
    if (sent === undefined) return { error: "invalid_input" };
    if (body.expectedNoSubmission === true) {
      return { error: body.expectedSubmissionId === undefined ? "conflict" : "invalid_input" };
    }
    const key = requestKeyOf(state, account.id, "teacher.work-grade.put", body.requestKey, [
      params.documentId,
      body.expectedSubmissionId?.toLowerCase() ?? null,
      body.grade,
      body.reason,
      body.publish,
      body.points === undefined ? "unsent" : sent,
      body.rubricVersion ?? "unsent",
    ]);
    if (key.use === "other") return { error: "conflict" };
    if (key.use === "repeat") {
      const stored = grades.get(state.assignments)?.get(params.documentId) ?? [];
      return { status: 200, body: teacherGrade(stored) };
    }
    if (work.state !== "submitted") return { error: "conflict" };
    if (submissionChanged(state, params.documentId, body.expectedSubmissionId?.toLowerCase())) {
      return { error: "conflict" };
    }
    const rows = grades.get(state.assignments) ?? new Map<string, GradeEntry[]>();
    const history = rows.get(params.documentId) ?? [];
    const latest = history.at(-1);
    // OC-7: another version than the one in force is a conflict; 20261227730000 is the real rule.
    const inForce = latestRubricIds(state, work.assignmentId).version;
    if (body.rubricVersion !== undefined && body.rubricVersion !== inForce) {
      return { error: "conflict" };
    }
    // Without the field the points of the latest entry stay.
    const points = body.points === undefined ? (latest?.points ?? null) : sent;
    const same = latest?.grade === body.grade && samePoints(latest.points ?? null, points);
    // A value already written keeps its version unless the teacher names the one in force.
    const rubricVersion =
      same && body.rubricVersion === undefined ? (latest.rubricVersion ?? null) : inForce;
    if (
      same &&
      (latest.rubricVersion ?? null) === rubricVersion &&
      (!body.publish || latest.published)
    ) {
      key.remember();
      return { status: 200, body: teacherGrade(history) };
    }
    const shown = history.findLast(({ published }) => published);
    if (
      body.reason === null &&
      (changes(latest, body.grade, points) || (body.publish && changes(shown, body.grade, points)))
    ) {
      return { error: "invalid_input" };
    }
    const justification = assessments.get(state.assignments)?.get(params.documentId)?.at(-1);
    if (history.length >= 100 || (body.publish && justification === undefined)) {
      return { error: "conflict" };
    }
    const entry: GradeEntry = {
      id: crypto.randomUUID(),
      grade: body.grade,
      previousGrade: latest?.grade ?? null,
      reason: body.reason,
      published: body.publish,
      justificationId: body.publish ? justification!.id : null,
      authorId: account.id,
      recordedAt: new Date().toISOString(),
      points,
      previousPoints: latest?.points ?? null,
      rubricVersion,
      justificationRubricVersion: body.publish ? justification!.rubricVersion : null,
    };
    rows.set(params.documentId, [...history, entry]);
    grades.set(state.assignments, rows);
    const differs = shown?.grade !== entry.grade || !samePoints(shown.points ?? null, points);
    if (entry.published && differs) {
      noteGrade(state, {
        recipientId: work.studentId,
        kind: shown === undefined ? "grade_published" : "grade_changed",
        targetId: work.assignmentId,
        documentId: params.documentId,
        createdAt: entry.recordedAt,
      });
    }
    key.remember();
    return { status: 200, body: teacherGrade([...history, entry]) };
  },
  "student.work-grade.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find(({ documentId }) => documentId === params.documentId);
    const assignment = state.assignments.find(({ id }) => id === work?.assignmentId);
    const course = work === undefined ? undefined : courseOfWork(state, work);
    if (
      work?.studentId !== account.id ||
      assignment === undefined ||
      assignment.content.isPractice === true ||
      course?.studentIds.includes(account.id) !== true
    )
      return { error: "not_found" };
    const published = publishedGradesOf(state, params.documentId);
    const history = published.map(
      (
        {
          id,
          grade,
          reason,
          justificationId,
          recordedAt,
          points,
          rubricVersion,
          justificationRubricVersion,
        },
        index,
      ) => ({
        id,
        grade,
        previousGrade: published[index - 1]?.grade ?? null,
        reason,
        justificationId: justificationId!,
        publishedAt: recordedAt,
        points: points ?? null,
        previousPoints: published[index - 1]?.points ?? null,
        rubricVersion: rubricVersion ?? null,
        ...(typeof justificationRubricVersion === "number" ? { justificationRubricVersion } : {}),
      }),
    );
    return { status: 200, body: { official: false, grade: history.at(-1) ?? null, history } };
  },
};
