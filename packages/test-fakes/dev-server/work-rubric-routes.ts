import type { Operations } from "../../contracts/index.ts";

import { latestRubricDefinition, latestRubricIds } from "./assignment-rubric-routes.ts";
import type { Handlers } from "./server.ts";
import { taughtWork } from "./teacher-routes.ts";
import { courseOfWork, teachesCourse, type State } from "./state.ts";

// SRV-V17-RUBRIC-LEVEL: the teacher's marks of a level per rubric criterion on the dev fake
// server. Only a teacher of the work reads and writes her own marks, bound to the latest rubric
// version (version 0 and the six default criteria while none is set); a student, another teacher,
// an unknown work and a criterion outside the latest version read the same 404. The real rules
// are 20261219270000_work_rubric_level.sql.
type Mark = { level: 0 | 1 | 2 | null; note: string | null };

// Keyed by the assignments array, which a reset of the state replaces (the State object itself is kept).
const marks = new WeakMap<object, Map<string, Mark>>();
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

type AssessmentOutcome =
  | { readonly error: "forbidden" | "conflict" | "invalid_input" }
  | { readonly publication: Omit<Assessment, "criteria">; readonly created: boolean };

/** One work of a graded, submitted assignment that the account teaches; appends a correction. */
function publishAssessment(
  state: State,
  account: Parameters<typeof taughtWork>[1],
  documentId: string,
  rubricVersion: number,
  levels: readonly { criterionId: string; level: 0 | 1 | 2 }[],
  feedback: string | null,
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
  if (
    byId.size !== levels.length ||
    [...byId.keys()].some((id) => !ids.includes(id)) ||
    (byId.size === 0 && feedback === null) ||
    badFeedback(feedback)
  ) {
    return { error: "invalid_input" };
  }
  if (work.state !== "submitted" || rubricVersion !== version) return { error: "conflict" };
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
    JSON.stringify(latest.selectedLevels) === JSON.stringify(selectedLevels)
  ) {
    const { id, rubricVersion: savedVersion, replaces, publishedAt } = latest;
    return {
      publication: {
        id,
        rubricVersion: savedVersion,
        selectedLevels: latest.selectedLevels,
        feedback: latest.feedback,
        replaces,
        publishedAt,
      },
      created: false,
    };
  }
  const publication = {
    id: crypto.randomUUID(),
    rubricVersion: version,
    selectedLevels,
    feedback,
    replaces: latest?.id ?? null,
    publishedAt: new Date().toISOString(),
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

export const WORK_RUBRIC_HANDLERS: Handlers = {
  "teacher.work-rubric.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignmentId = assignmentOfWork(state, params.documentId);
    if (assignmentId === undefined || !taughtWork(state, account, params.documentId)) {
      return { error: "not_found" };
    }
    const { version, ids } = latestRubricIds(state, assignmentId);
    const stored = marks.get(state.assignments);
    return {
      status: 200,
      body: {
        rubricVersion: version,
        marks: ids.map((criterionId) => {
          const mark = stored?.get(keyOf(account.id, params.documentId, version, criterionId));
          return { criterionId, level: mark?.level ?? null, note: mark?.note ?? null };
        }),
      },
    };
  },
  "teacher.work-rubric-mark.put": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const assignmentId = assignmentOfWork(state, params.documentId);
    if (assignmentId === undefined || !taughtWork(state, account, params.documentId)) {
      return { error: "not_found" };
    }
    const { version, ids } = latestRubricIds(state, assignmentId);
    if (!ids.includes(params.criterionId)) return { error: "not_found" };
    if (body.note !== null && body.note.trim() === "") return { error: "invalid_input" };
    const all = marks.get(state.assignments) ?? new Map<string, Mark>();
    const key = keyOf(account.id, params.documentId, version, params.criterionId);
    if (body.level === null && body.note === null) all.delete(key);
    else all.set(key, { level: body.level, note: body.note });
    marks.set(state.assignments, all);
    return {
      status: 200,
      body: { criterionId: params.criterionId, level: body.level, note: body.note },
    };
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
    const outcome = publishAssessment(
      state,
      account,
      params.documentId,
      body.rubricVersion,
      body.selectedLevels,
      body.feedback,
    );
    if ("error" in outcome) return { error: outcome.error };
    return { status: 200, body: outcome.publication };
  },
  "teacher.assessment-publications.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const ids = body.works.map(({ documentId }) => documentId);
    if (
      new Set(ids).size !== ids.length ||
      body.works.some(({ feedback }) => badFeedback(feedback))
    )
      return { error: "invalid_input" };
    if (
      body.works.some(
        ({ documentId }) => assignmentOfWork(state, documentId) !== params.assignmentId,
      )
    )
      return { error: "forbidden" };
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
};
