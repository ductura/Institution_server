// A teacher opens a course on the dev fake server (NAS-KOLEGIJ-SRV: teacher.course-openings.post,
// institution.admin-course-openings.get, institution.admin-course-opening-resolution.post, and
// ARH-D4 institution.admin-course-handover.post). A
// course of the same academic year and name (case and runs of white space ignored, one merged away
// excepted) is offered instead of a second one; otherwise the caller becomes the holder of a new
// course and the opening waits for the administrator, who keeps it or merges it into another course
// of the year. The real rules are institution.teacher_open_course and
// institution.admin_resolve_teacher_course (20261221280000). A handover names any teacher of the
// institution the holder, and the previous holder leaves the course (institution.hand_over_course,
// O8, 20261226490000), with the refusals in the order of the database.
import { randomBytes, randomUUID } from "node:crypto";

import type { Handlers } from "./server.ts";
import { courseLevelOf, courseTeachers, type State } from "./state.ts";

type Opening = {
  readonly courseId: string;
  readonly openedBy: string;
  readonly openedAt: string;
  resolution: "kept" | "merged" | null;
  resolvedAt: string | null;
  mergedInto: string | null;
};

/** The openings by courses array, which a reset of the state (POST /__lazni/ponovno) replaces. */
const OPENINGS = new WeakMap<object, Opening[]>();

const openingsOf = (state: State): Opening[] => {
  let openings = OPENINGS.get(state.courses);
  if (openings === undefined) OPENINGS.set(state.courses, (openings = []));
  return openings;
};

/** A course opened by a teacher and waiting for the administrator (for tests that need one at once). */
export function seedOpening(
  state: State,
  courseId: string,
  openedBy: string,
  openedAt: string,
): void {
  openingsOf(state).push({
    courseId,
    openedBy,
    openedAt,
    resolution: null,
    resolvedAt: null,
    mergedInto: null,
  });
}

/** A course an administrator merged into another one (it stands for that course). */
export const isMergedAway = (state: State, courseId: string): boolean =>
  openingsOf(state).some((o) => o.courseId === courseId && o.resolution === "merged");

export const readName = (name: string) => name.replace(/\s+/gu, " ").toLowerCase();

function newCode(): string {
  const hex = randomBytes(8).toString("hex").toUpperCase();
  return hex.match(/.{4}/gu)?.join("-") ?? hex;
}

export const COURSE_OPENINGS_HANDLERS: Handlers = {
  "teacher.course-openings.post": ({ state, account, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("teacher")) return { error: "forbidden" };
    if (courseLevelOf(body.aiPolicy, body.aiLevelKey) === null) return { error: "invalid_input" };
    const openings = openingsOf(state);
    const wanted = readName(body.name);
    // A course merged away stands for the course it was merged into, as in the database.
    const resolved = (c: (typeof state.courses)[number]) => {
      let at = c;
      for (let depth = 0; depth < 16; depth += 1) {
        const merged = openings.find((o) => o.courseId === at.id && o.resolution === "merged");
        const next = state.courses.find((x) => x.id === merged?.mergedInto);
        if (next === undefined) return at;
        at = next;
      }
      return at;
    };
    const live = state.courses.filter(
      (c) => c.academicYear === body.academicYear && readName(c.name) === wanted,
    );
    const same = live
      .map(resolved)
      .sort(
        (a, b) =>
          Number(openings.some((o) => o.courseId === a.id && o.resolution === null)) -
          Number(openings.some((o) => o.courseId === b.id && o.resolution === null)),
      )[0];
    if (same !== undefined) {
      return {
        status: 200,
        body: {
          outcome: "existing",
          courseId: same.id,
          name: same.name,
          academicYear: same.academicYear,
          isMember:
            courseTeachers(same).includes(account.id) || same.studentIds.includes(account.id),
        },
      };
    }
    const id = randomUUID();
    const enrollmentCode = newCode();
    const validUntil = new Date(now.getTime() + 30 * 86_400_000).toISOString();
    state.courses.push({
      id,
      name: body.name,
      academicYear: body.academicYear,
      aiPolicy: body.aiPolicy,
      ...(body.aiLevelKey === undefined ? {} : { aiLevelKey: body.aiLevelKey }),
      holderId: account.id,
      createdBy: account.id,
      studentIds: [],
      groups: [],
      codes: [{ code: enrollmentCode, validUntil, active: true }],
      removed: [],
    });
    openings.push({
      courseId: id,
      openedBy: account.id,
      openedAt: now.toISOString(),
      resolution: null,
      resolvedAt: null,
      mergedInto: null,
    });
    return {
      status: 201,
      body: {
        outcome: "created",
        courseId: id,
        name: body.name,
        academicYear: body.academicYear,
        enrollmentCode,
        enrollmentCodeValidUntil: validUntil,
      },
    };
  },
  "institution.admin-course-openings.get": ({ state, account }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const openings = openingsOf(state);
    const courses = [...openings].reverse().flatMap((o) => {
      const course = state.courses.find((c) => c.id === o.courseId);
      if (course === undefined) return [];
      const pending = o.resolution === null;
      const similar = pending
        ? state.courses.find(
            (c) =>
              c.id !== course.id &&
              c.academicYear === course.academicYear &&
              readName(c.name) === readName(course.name) &&
              !openings.some((x) => x.courseId === c.id),
          )
        : undefined;
      return [
        {
          courseId: course.id,
          name: course.name,
          academicYear: course.academicYear,
          aiPolicy: course.aiPolicy,
          openedBy: o.openedBy,
          openedAt: o.openedAt,
          state: o.resolution ?? ("pending" as const),
          resolvedAt: o.resolvedAt,
          mergedInto: o.mergedInto,
          similarCourseId: similar?.id ?? null,
        },
      ];
    });
    return { status: 200, body: { courses, truncated: false } };
  },
  "institution.admin-course-opening-resolution.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    if ((body.resolution === "kept") !== (body.targetCourseId === null))
      return { error: "invalid_input" };
    const openings = openingsOf(state);
    const opening = openings.find((o) => o.courseId === params.courseId.toLowerCase());
    if (opening === undefined) return { error: "not_found" };
    const target = body.targetCourseId?.toLowerCase() ?? null;
    if (opening.resolution !== null) {
      return opening.resolution === body.resolution && opening.mergedInto === target
        ? { status: 200, body: { courseId: opening.courseId, resolution: opening.resolution } }
        : { error: "conflict" };
    }
    if (target !== null) {
      const course = state.courses.find((c) => c.id === opening.courseId)!;
      const into = state.courses.find((c) => c.id === target);
      if (
        into === undefined ||
        into.id === course.id ||
        into.academicYear !== course.academicYear ||
        openings.some((o) => o.courseId === into.id && o.resolution === "merged")
      )
        return { error: "invalid_input" };
      if (state.assignments.some((a) => a.courseId === course.id)) return { error: "conflict" };
      // As institution.admin_resolve_teacher_course: every open member moves to the target in the
      // same role, and the opened course keeps no member, holder or active code.
      const intoTeachers = courseTeachers(into);
      for (const teacherId of courseTeachers(course))
        if (!intoTeachers.includes(teacherId) && !into.studentIds.includes(teacherId))
          (into.teacherIds ??= []).push(teacherId);
      for (const studentId of course.studentIds)
        if (!into.studentIds.includes(studentId) && !intoTeachers.includes(studentId))
          into.studentIds.push(studentId);
      state.courses[state.courses.indexOf(course)] = {
        ...course,
        holderId: "",
        teacherIds: [],
        studentIds: [],
        groups: course.groups.map((g) => ({ ...g, teacherIds: [], studentIds: [] })),
        codes: course.codes.map((c) => ({ ...c, active: false })),
      };
    }
    opening.resolution = body.resolution;
    opening.resolvedAt = now.toISOString();
    opening.mergedInto = target;
    return { status: 200, body: { courseId: opening.courseId, resolution: body.resolution } };
  },
  "institution.admin-course-handover.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const courseId = params.courseId.toLowerCase();
    const holderId = body.holderId.toLowerCase();
    if (holderId === account.id) return { error: "invalid_input" };
    const index = state.courses.findIndex((c) => c.id === courseId);
    if (index < 0) return { error: "not_found" };
    const course = state.courses[index]!;
    // A course without a holder has an empty holderId here.
    if ((course.holderId || null) !== (body.expectedHolderId?.toLowerCase() ?? null))
      return { error: "conflict" };
    const holder = state.accounts.find((a) => a.id === holderId);
    if (!holder?.roles.includes("teacher") || course.studentIds.includes(holderId))
      return { error: "invalid_input" };
    // A course merged away has no holder and takes no member, which the database finds last.
    if (isMergedAway(state, courseId)) return { error: "not_found" };
    if (course.holderId === holderId)
      return { status: 200, body: { courseId, holderId, handedOver: false } };
    // As institution.hand_over_course: the previous holder's teaching of the course and of its
    // groups ends; the new holder is no longer one of the other teachers.
    const previous = course.holderId;
    state.courses[index] = {
      ...course,
      holderId,
      teacherIds: (course.teacherIds ?? []).filter((id) => id !== holderId && id !== previous),
      groups: course.groups.map((g) => ({
        ...g,
        teacherIds: g.teacherIds.filter((id) => id !== previous),
      })),
    };
    return { status: 200, body: { courseId, holderId, handedOver: true } };
  },
};
