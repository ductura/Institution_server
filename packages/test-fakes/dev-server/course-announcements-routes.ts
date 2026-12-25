// NF-N-OBJAVA-SRV: announcements of a teacher to a course or one seminar group, in the dev fake
// server. The holder or a teacher of the course itself posts to the whole course; a teacher of a
// group (or of the team) also posts to that group. The holder and the whole teaching team read all
// of them; an open student reads the whole-course ones and those of their own group; everyone else
// reads 404. Append-only; a correction names an announcement of the same course and audience. The
// real rules are in migration 20261222000000.
import type { Handlers } from "./server.ts";
import { stateOf } from "./notification-archive-routes.ts";
import { requestKeyOf } from "./request-key.ts";
import { type Account, type Course, courseTeachers, IDS, type State } from "./state.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const PAGE = 50;
const DAILY_LIMIT = 50;

/** The demo announcement to the whole course, and the demo student's notification of it. */
export const DEMO_ANNOUNCEMENT_ID = "00000000-0000-4000-8000-000000001751";
export const DEMO_ANNOUNCEMENT_NOTIFICATION_ID = "00000000-0000-4000-8000-000000001752";
/** When the demo student read the demo notification, per fake state. */
export const announcementReadAt = new WeakMap<State, string>();

type Announcement = {
  announcementId: string;
  courseId: string;
  groupId: string | null;
  title: string;
  body: string;
  authorId: string;
  correctsId: string | null;
  createdAt: string;
};

const stored = new WeakMap<State, Announcement[]>();
const announcementsOf = (state: State): Announcement[] => {
  let list = stored.get(state);
  if (list === undefined) {
    list = [
      {
        announcementId: DEMO_ANNOUNCEMENT_ID,
        courseId: IDS.course,
        groupId: null,
        title: "Dobrodošlica",
        body: "Dobro došli na kolegij. Prvo predavanje je u ponedjeljak.",
        authorId: IDS.teacher,
        correctsId: null,
        createdAt: "2026-12-01T09:00:00.000Z",
      },
    ];
    stored.set(state, list);
  }
  return list;
};

const findCourse = (state: State, id: string): Course | undefined =>
  UUID.test(id) ? state.courses.find((c) => c.id === id) : undefined;

const isTeacher = (account: Account) => account.roles.includes("teacher");
/** The holder or a teacher of the course itself (not of only a seminar group). */
const teachesCourse = (course: Course, account: Account): boolean =>
  isTeacher(account) &&
  (course.holderId === account.id || (course.teacherIds ?? []).includes(account.id));
const inTeam = (course: Course, account: Account): boolean =>
  isTeacher(account) && courseTeachers(course).includes(account.id);
const openGroupOf = (course: Course, account: Account) =>
  course.groups.find((g) => g.studentIds.includes(account.id));
const isOpenStudent = (course: Course, account: Account): boolean =>
  account.roles.includes("student") &&
  course.studentIds.includes(account.id) &&
  !course.removed.includes(account.id);

const view = (a: Announcement) => ({
  announcementId: a.announcementId,
  groupId: a.groupId,
  title: a.title,
  body: a.body,
  authorId: a.authorId,
  correctsId: a.correctsId,
  createdAt: a.createdAt,
});

/** Newest first, a page of 50; null cursor is the first page. undefined: the cursor is not in the list. */
function pageOf(list: readonly Announcement[], before: string | undefined) {
  const sorted = [...list].sort(
    (a, b) =>
      b.createdAt.localeCompare(a.createdAt) || b.announcementId.localeCompare(a.announcementId),
  );
  let rest = sorted;
  if (before !== undefined) {
    const at = sorted.findIndex((a) => a.announcementId === before);
    if (at < 0) return undefined;
    rest = sorted.slice(at + 1);
  }
  const page = rest.slice(0, PAGE);
  return {
    announcements: page.map(view),
    nextBefore: rest.length > PAGE ? (page.at(-1)?.announcementId ?? null) : null,
  };
}

const reads = (course: Course, account: Account, a: Announcement): boolean =>
  isOpenStudent(course, account) &&
  (a.groupId === null || openGroupOf(course, account)?.id === a.groupId);

const cursorOf = (query: { before?: string | undefined }): string | undefined =>
  query.before === undefined ? undefined : query.before.toLowerCase();

export const COURSE_ANNOUNCEMENT_HANDLERS: Handlers = {
  "teacher.course-announcements.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const course = findCourse(state, params.courseId);
    // Another's is the same as none: without a relation to the course, 404; a member of the
    // course without the right to post, 403.
    if (course === undefined || !(inTeam(course, account) || isOpenStudent(course, account)))
      return { error: "not_found" };
    const groupId = body.groupId ?? null;
    if (groupId === null) {
      if (!teachesCourse(course, account)) return { error: "forbidden" };
    } else {
      if (!inTeam(course, account)) return { error: "forbidden" };
      const group = course.groups.find((g) => g.id === groupId);
      if (group === undefined) return { error: "not_found" };
      if (!(teachesCourse(course, account) || group.teacherIds.includes(account.id)))
        return { error: "forbidden" };
    }
    const list = announcementsOf(state);
    const correctsId = body.correctsId ?? null;
    // ARH-S9b: a repeated request answers with the announcement it posted, before every limit.
    const key = requestKeyOf(
      state,
      account.id,
      "teacher.course-announcements.post",
      body.requestKey,
      [course.id, groupId, body.title, body.body, correctsId],
    );
    if (key.use === "other") return { error: "invalid_input" };
    const posted = list.find((a) => a.announcementId === key.outcomeId);
    if (posted !== undefined) return { status: 201, body: { announcement: view(posted) } };
    if (
      correctsId !== null &&
      !list.some(
        (a) => a.announcementId === correctsId && a.courseId === course.id && a.groupId === groupId,
      )
    )
      return { error: "invalid_input" };
    const since = now.getTime() - 24 * 60 * 60 * 1000;
    if (
      list.filter((a) => a.courseId === course.id && Date.parse(a.createdAt) > since).length >=
      DAILY_LIMIT
    )
      return { error: "invalid_input" };
    const created: Announcement = {
      announcementId: `c8000000-0000-4000-8000-${String(list.length + 1).padStart(12, "0")}`,
      courseId: course.id,
      groupId,
      title: body.title,
      body: body.body,
      authorId: account.id,
      correctsId,
      createdAt: now.toISOString(),
    };
    list.push(created);
    key.remember(created.announcementId);
    return { status: 201, body: { announcement: view(created) } };
  },
  "teacher.course-announcements.get": ({ state, account, params, query }) => {
    if (account === null) return { error: "unauthorized" };
    const course = findCourse(state, params.courseId);
    if (course === undefined || !inTeam(course, account)) return { error: "not_found" };
    const page = pageOf(
      announcementsOf(state).filter((a) => a.courseId === course.id),
      cursorOf(query),
    );
    if (page === undefined) return { error: "not_found" };
    return {
      status: 200,
      headers: { "cache-control": "private, no-store" },
      body: { courseId: course.id, ...page },
    } as never;
  },
  "student.course-announcements.get": ({ state, account, params, query }) => {
    if (account === null) return { error: "unauthorized" };
    const course = findCourse(state, params.courseId);
    if (course === undefined || !isOpenStudent(course, account)) return { error: "not_found" };
    const page = pageOf(
      announcementsOf(state).filter((a) => a.courseId === course.id && reads(course, account, a)),
      cursorOf(query),
    );
    if (page === undefined) return { error: "not_found" };
    return {
      status: 200,
      headers: { "cache-control": "private, no-store" },
      body: { courseId: course.id, ...page },
    } as never;
  },
  "notifications.course-announcements.list.get": ({ state, account, query, now }) => {
    if (account === null) return { error: "unauthorized" };
    const owns = account.id === IDS.student;
    if (
      query.before !== undefined &&
      (!owns || query.before.toLowerCase() !== DEMO_ANNOUNCEMENT_NOTIFICATION_ID)
    )
      return { error: "not_found" };
    const notification = {
      id: DEMO_ANNOUNCEMENT_NOTIFICATION_ID,
      kind: "course_announcement" as const,
      targetId: DEMO_ANNOUNCEMENT_ID,
      courseId: IDS.course,
      createdAt: "2026-12-01T09:00:00.000Z",
      readAt: announcementReadAt.get(state) ?? null,
      ...stateOf(state, DEMO_ANNOUNCEMENT_NOTIFICATION_ID, now),
    };
    return {
      status: 200,
      body: {
        notifications: owns && query.before === undefined ? [notification] : [],
        nextBefore: null,
      },
    };
  },
};
