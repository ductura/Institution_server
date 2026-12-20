// Course setup routes of the dev fake server (SRV-03, Ductus#2028
// c.7008147932): the administrator's course with its holder and groups, the
// seminar groups of a course and their teachers, and a teacher's new
// assignment. Access comes from relations in the state (a teacher of the
// course team, the administrator of the one institution), never from a role
// alone where the real server asks for a relation (C-23).
import { randomUUID } from "node:crypto";

import type { Handlers } from "./server.ts";
import {
  courseLevelOf,
  courseTeachers,
  keptPurposeReasons,
  parseInstant,
  teachesCourse,
  validPurposeReasons,
  type Account,
  type AssignmentContent,
  type Course,
  type State,
} from "./state.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const isAdmin = (account: Account | null): boolean =>
  account?.roles.includes("institution_admin") ?? false;
const isTeacher = (state: State, id: string): boolean =>
  state.accounts.some((a) => a.id === id && a.roles.includes("teacher"));

/** The course for its team (C-7) or the administrator; null for anyone else. */
function managedCourse(state: State, account: Account | null, id: string): Course | null {
  const course = state.courses.find((c) => c.id === id);
  if (course === undefined || account === null) return null;
  return isAdmin(account) || teachesCourse(course, account) ? course : null;
}

const byName = new Intl.Collator("hr");
const AI_POLICIES = ["prohibited", "partially_allowed", "encouraged"] as const;

/** The retry key of each created assignment and the content it was created with. */
const requests = new WeakMap<State, Map<string, { id: string; content: string }>>();

/** Fake time of every role confirmation: the state keeps no history of roles. */
const CONFIRMED_AT = "2026-09-01T08:00:00.000Z";

/** A person by id for the administrator's reads; null name when the account is unknown. */
function person(
  state: State,
  id: string,
): { personId: string; name: { givenName: string; familyName: string } | null } {
  const found = state.accounts.find((a) => a.id === id);
  return {
    personId: id,
    name: found === undefined ? null : { givenName: found.givenName, familyName: found.familyName },
  };
}

/** By family and given name (hr collation), then id, those without a name last. */
function byPerson(a: ReturnType<typeof person>, b: ReturnType<typeof person>): number {
  if (a.name === null || b.name === null) {
    if (a.name !== b.name) return a.name === null ? 1 : -1;
  } else {
    const order =
      byName.compare(a.name.familyName, b.name.familyName) ||
      byName.compare(a.name.givenName, b.name.givenName);
    if (order !== 0) return order;
  }
  return a.personId < b.personId ? -1 : a.personId > b.personId ? 1 : 0;
}

const people = (state: State, ids: readonly string[]): ReturnType<typeof person>[] =>
  [...new Set(ids)].map((id) => person(state, id)).sort(byPerson);

/** YYYY/YYYY with the second year the first plus one. */
const isAcademicYear = (year: string): boolean => {
  const match = /^(\d{4})\/(\d{4})$/u.exec(year);
  return match !== null && Number(match[2]) === Number(match[1]) + 1;
};

export const COURSE_SETUP_HANDLERS: Handlers = {
  // LOK-SRV-2: the administrator's reads of courses, years and teacher roles.
  "institution.admin-courses.get": ({ state, account, query }) => {
    if (!isAdmin(account)) return { error: "forbidden" };
    if (!isAcademicYear(query.academicYear)) return { error: "invalid_input" };
    const courses = state.courses
      .filter((c) => c.academicYear === query.academicYear)
      .sort((a, b) => byName.compare(a.name, b.name) || (a.id < b.id ? -1 : 1))
      .map((c) => ({
        courseId: c.id,
        name: c.name,
        students: c.studentIds.length,
        holder: person(state, c.holderId),
        team: people(
          state,
          courseTeachers(c).filter((id) => id !== c.holderId),
        ),
        groups: c.groups.map((g) => ({
          groupId: g.id,
          name: g.name,
          students: g.studentIds.length,
          teachers: people(state, g.teacherIds),
        })),
      }));
    return { status: 200, body: { academicYear: query.academicYear, courses } };
  },
  "institution.academic-years.get": ({ state, account }) => {
    if (!isAdmin(account)) return { error: "forbidden" };
    const years = [...new Set(state.courses.map((c) => c.academicYear))].sort().reverse();
    return { status: 200, body: { years } };
  },
  "institution.teacher-roles.get": ({ state, account }) => {
    if (!isAdmin(account)) return { error: "forbidden" };
    const teachers = state.accounts.filter((a) => a.roles.includes("teacher"));
    const pending = state.accounts.filter((a) => a.roles.length === 0);
    return {
      status: 200,
      body: {
        pending: people(
          state,
          pending.map((a) => a.id),
        ).map((p) => ({ ...p, revokedAt: null })),
        confirmed: people(
          state,
          teachers.map((a) => a.id),
        ).map((p) => ({
          ...p,
          confirmedAt: CONFIRMED_AT,
          forReview: false,
        })),
      },
    };
  },
  "institution.admin-courses.post": ({ state, account, body }) => {
    if (account === null || !isAdmin(account)) return { error: "forbidden" };
    if (!isTeacher(state, body.holderId.toLowerCase())) return { error: "invalid_input" };
    if (new Set(body.groups).size !== body.groups.length) return { error: "invalid_input" };
    const level = courseLevelOf(body.aiPolicy, body.aiLevelKey);
    if (level === null) return { error: "invalid_input" };
    const holderId = body.holderId.toLowerCase();
    const same = state.courses.find(
      (c) =>
        c.createdBy === account.id && c.name === body.name && c.academicYear === body.academicYear,
    );
    if (same !== undefined) {
      if (
        same.aiPolicy !== body.aiPolicy ||
        (same.aiLevelKey ?? same.aiPolicy) !== level ||
        same.holderId !== holderId
      )
        return { error: "conflict" };
      return {
        status: 200,
        body: { id: same.id, groups: same.groups.map((g) => ({ id: g.id, name: g.name })) },
      };
    }
    const groups = body.groups.map((name) => ({
      id: randomUUID(),
      name,
      teacherIds: [],
      studentIds: [],
    }));
    const id = randomUUID();
    state.courses.push({
      id,
      name: body.name,
      academicYear: body.academicYear,
      aiPolicy: body.aiPolicy,
      ...(body.aiLevelKey === undefined ? {} : { aiLevelKey: body.aiLevelKey }),
      holderId,
      createdBy: account.id,
      studentIds: [],
      groups,
      codes: [],
      removed: [],
    });
    return { status: 200, body: { id, groups: groups.map((g) => ({ id: g.id, name: g.name })) } };
  },
  "institution.course-groups.get": ({ state, account, params }) => {
    const course = managedCourse(state, account, params.courseId);
    if (course === null) return { error: "forbidden" };
    const groups = [...course.groups]
      .sort((a, b) => byName.compare(a.name, b.name) || (a.id < b.id ? -1 : 1))
      .map((g) => ({
        id: g.id,
        name: g.name,
        teachers: g.teacherIds
          .map((id) => state.accounts.find((a) => a.id === id))
          .filter((a): a is Account => a !== undefined)
          .sort(
            (a, b) =>
              byName.compare(a.familyName, b.familyName) ||
              byName.compare(a.givenName, b.givenName) ||
              (a.id < b.id ? -1 : 1),
          )
          .map((a) => ({ id: a.id, givenName: a.givenName, familyName: a.familyName })),
        students: g.studentIds.length,
      }));
    return { status: 200, body: { groups } };
  },
  "institution.course-groups.post": ({ state, account, params, body }) => {
    const course = managedCourse(state, account, params.courseId);
    if (course === null) return { error: "forbidden" };
    const same = course.groups.find((g) => g.name === body.name);
    if (same !== undefined) return { status: 200, body: { id: same.id } };
    const id = randomUUID();
    course.groups.push({ id, name: body.name, teacherIds: [], studentIds: [] });
    return { status: 200, body: { id } };
  },
  "institution.course-group-teachers.post": ({ state, account, params, body }) => {
    const course = state.courses.find((c) => c.groups.some((g) => g.id === params.groupId));
    if (course === undefined || managedCourse(state, account, course.id) === null)
      return { error: "forbidden" };
    const teacherId = body.teacherId.toLowerCase();
    if (!isTeacher(state, teacherId)) return { error: "invalid_input" };
    const group = course.groups.find((g) => g.id === params.groupId)!;
    if (group.teacherIds.includes(teacherId)) return { status: 200, body: { assigned: false } };
    group.teacherIds.push(teacherId);
    return { status: 200, body: { assigned: true } };
  },
  // UGOVORI-API (SRV-AV): the current version, for a teacher of the course.
  "institution.assignment.get": ({ state, account, params }) => {
    if (!UUID.test(params.assignmentId)) return { error: "invalid_input" };
    const assignment = state.assignments.find((a) => a.id === params.assignmentId.toLowerCase());
    const course = state.courses.find((c) => c.id === assignment?.courseId);
    if (assignment === undefined || account === null || !course || !teachesCourse(course, account))
      return { error: "not_found" };
    return {
      status: 200,
      body: {
        assignmentId: assignment.id,
        courseId: assignment.courseId,
        versionNo: assignment.version,
        ...assignment.content,
        isPractice: assignment.content.isPractice ?? false,
      },
    };
  },
  "teacher.assignment-grade.get": ({ state, account, params }) => {
    const assignment = state.assignments.find((a) => a.id === params.assignmentId.toLowerCase());
    const course = state.courses.find((c) => c.id === assignment?.courseId);
    if (!assignment || !account || !course || !teachesCourse(course, account)) {
      return { error: "not_found" };
    }
    if (assignment.content.isPractice) return { error: "practice_assignment" };
    return { status: 200, body: { eligible: true } };
  },
  "institution.course-assignments.post": ({ state, account, params, body }) => {
    const course = state.courses.find((c) => c.id === params.courseId);
    if (course === undefined || account === null || !teachesCourse(course, account))
      return { error: "forbidden" };
    const opensAt = parseInstant(body.opensAt);
    const dueAt = parseInstant(body.dueAt);
    if (opensAt === null || dueAt === null) return { error: "invalid_input" };
    const { requestKey, groupIds, aiPurposeReasons, ...fields } = body;
    const content: AssignmentContent = {
      ...fields,
      // ED-D-SVRHE-SRV: absent and {} are the same version.
      ...keptPurposeReasons(aiPurposeReasons),
      opensAt,
      dueAt,
      isPractice: fields.isPractice ?? false,
    };
    // UGOVORI-API: the groups are the course's, each once; summary only needs AI help and no purpose.
    const groups = (groupIds ?? []).map((id) => id.toLowerCase());
    if (groupIds !== undefined) content.groupIds = groups;
    if (
      new Set(groups).size !== groups.length ||
      groups.some((id) => !course.groups.some((g) => g.id === id)) ||
      (content.aiSummaryOnly === true &&
        (content.aiPolicy === "prohibited" || content.aiPurposes.length > 0)) ||
      (content.wordMin !== null && content.wordMax !== null && content.wordMin > content.wordMax) ||
      (content.aiPolicy === "prohibited" && content.aiPurposes.length > 0) ||
      !validPurposeReasons(content) ||
      // An assignment keeps or narrows its course's rule on AI help.
      AI_POLICIES.indexOf(content.aiPolicy) > AI_POLICIES.indexOf(course.aiPolicy)
    )
      return { error: "invalid_input" };
    const key = requestKey.toLowerCase();
    const seen = requests.get(state) ?? new Map<string, { id: string; content: string }>();
    requests.set(state, seen);
    const text = JSON.stringify(content);
    const earlier = seen.get(key);
    if (earlier !== undefined) {
      if (earlier.content !== text) return { error: "conflict" };
      return { status: 201, body: { id: earlier.id } };
    }
    const id = randomUUID();
    seen.set(key, { id, content: text });
    state.assignments.push({
      id,
      courseId: course.id,
      version: 1,
      content,
      language: "hr",
      acknowledged: new Map(),
      read: new Map(),
      studentLanguage: new Map(),
    });
    return { status: 201, body: { id } };
  },
};
