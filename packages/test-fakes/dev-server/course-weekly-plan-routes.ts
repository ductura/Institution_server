// KOL-TJEDNI-SRV: the weekly plan of a course in the dev fake server. The holder or a teacher of the
// course team writes weeks (title, first day, note, linked assignments) and adds or removes
// materials (a pdf/pptx/docx file or an https link); an open student member reads the plan and the
// course's readers download the files. The holder or any member of the teaching team (a teacher of
// only a seminar group included) reads the plan as a teacher. Everyone else: teacher writes 403
// (404 for an unknown or malformed course), the reads and the download 404. The plan lives per fake state; the real rules
// are in migration 20261221940000.
import { requestKeyOf } from "./request-key.ts";
import type { Handlers } from "./server.ts";
import { type Account, type Course, courseTeachers, type State } from "./state.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const MAX_MATERIALS = 30;
const PDF = "application/pdf";
const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

type Material = {
  materialId: string;
  kind: "presentation" | "literature";
  title: string;
  fileName: string | null;
  mediaType: string | null;
  bytes: Uint8Array | null;
  url: string | null;
  addedAt: string;
  removed: boolean;
};
type Week = {
  weekNumber: number;
  title: string | null;
  startsOn: string | null;
  note: string | null;
  assignmentIds: string[];
  materials: Material[];
};

const stored = new WeakMap<State, Map<string, Map<number, Week>>>();
const weeksOf = (state: State, courseId: string): Map<number, Week> => {
  let all = stored.get(state);
  if (all === undefined) stored.set(state, (all = new Map()));
  let weeks = all.get(courseId);
  if (weeks === undefined) all.set(courseId, (weeks = new Map()));
  return weeks;
};

const teaches = (course: Course, account: Account): boolean =>
  account.roles.includes("teacher") &&
  (course.holderId === account.id || (course.teacherIds ?? []).includes(account.id));

/** Reads the plan as a teacher, as institution.course_page_relation: the holder or any member of the teaching team, a teacher of only a seminar group included. */
const readsAsTeacher = (course: Course, account: Account): boolean =>
  account.roles.includes("teacher") && courseTeachers(course).includes(account.id);

const isOpenStudent = (course: Course, account: Account): boolean =>
  account.roles.includes("student") &&
  course.studentIds.includes(account.id) &&
  !course.removed.includes(account.id);

const findCourse = (state: State, id: string): Course | undefined =>
  UUID.test(id) ? state.courses.find((c) => c.id === id.toLowerCase()) : undefined;

function editable(
  state: State,
  account: Account | null,
  id: string,
): { course: Course } | { error: "unauthorized" | "forbidden" | "not_found" } {
  if (account === null) return { error: "unauthorized" };
  const course = findCourse(state, id);
  if (course === undefined) return { error: "not_found" };
  return teaches(course, account) ? { course } : { error: "forbidden" };
}

const planOf = (state: State, courseId: string) => ({
  courseId,
  weeks: [...weeksOf(state, courseId).values()]
    .sort((a, b) => a.weekNumber - b.weekNumber)
    .map((week) => ({
      weekNumber: week.weekNumber,
      title: week.title,
      startsOn: week.startsOn,
      note: week.note,
      materials: week.materials
        .filter((m) => !m.removed)
        .map((m) => ({
          materialId: m.materialId,
          kind: m.kind,
          title: m.title,
          fileName: m.fileName,
          mediaType: m.mediaType,
          byteSize: m.bytes === null ? null : m.bytes.length,
          url: m.url,
          addedAt: m.addedAt,
        })),
      assignments: week.assignmentIds
        .flatMap((id) => state.assignments.filter((a) => a.id === id && a.courseId === courseId))
        .map((a) => ({ assignmentId: a.id, title: a.content.title, dueAt: a.content.dueAt }))
        .sort(
          (a, b) => a.dueAt.localeCompare(b.dueAt) || a.assignmentId.localeCompare(b.assignmentId),
        ),
    })),
});

/** A deterministic id (the fake has no clock of ids): the count of the course's materials so far, plus one. */
const nextMaterialId = (weeks: Map<number, Week>): string => {
  const count = [...weeks.values()].reduce((sum, w) => sum + w.materials.length, 0) + 1;
  return `c7000000-0000-4000-8000-${String(count).padStart(12, "0")}`;
};

const weekNumberOf = (text: string): number | null => {
  const n = Number(text);
  return /^[1-9][0-9]?$/u.test(text) && n >= 1 && n <= 60 ? n : null;
};

const realDate = (text: string): boolean => {
  const date = new Date(`${text}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text);
};

const startsWith = (bytes: Uint8Array, head: number[]): boolean =>
  head.every((byte, i) => bytes[i] === byte);

/** The media type of a file from its name and bytes, which must agree; null when not recognised. */
function recognise(fileName: string, bytes: Uint8Array): string | null {
  const name = fileName.toLowerCase();
  if (name.endsWith(".pdf")) return startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d]) ? PDF : null;
  const zip = startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]);
  if (name.endsWith(".pptx")) return zip ? PPTX : null;
  if (name.endsWith(".docx")) return zip ? DOCX : null;
  return null;
}

export const COURSE_WEEKLY_PLAN_HANDLERS: Handlers = {
  "teacher.course-weekly-plan.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const course = findCourse(state, params.courseId);
    if (course === undefined || !readsAsTeacher(course, account)) return { error: "not_found" };
    return {
      status: 200,
      headers: { "cache-control": "private, no-store" },
      body: planOf(state, course.id),
    } as never;
  },
  "teacher.course-week.put": ({ state, account, params, body }) => {
    const found = editable(state, account, params.courseId);
    if ("error" in found) return { error: found.error };
    const weekNumber = weekNumberOf(params.weekNumber);
    if (weekNumber === null) return { error: "not_found" };
    const ids = body.assignmentIds.map((id) => id.toLowerCase());
    const courseId = found.course.id;
    if (
      new Set(ids).size !== ids.length ||
      ids.some((id) => !state.assignments.some((a) => a.id === id && a.courseId === courseId)) ||
      (body.startsOn !== null && !realDate(body.startsOn))
    )
      return { error: "invalid_input" };
    const weeks = weeksOf(state, courseId);
    const week = weeks.get(weekNumber) ?? {
      weekNumber,
      title: null,
      startsOn: null,
      note: null,
      assignmentIds: [],
      materials: [],
    };
    week.title = body.title;
    week.startsOn = body.startsOn;
    week.note = body.note;
    week.assignmentIds = ids;
    weeks.set(weekNumber, week);
    return { status: 200, body: planOf(state, courseId) } as never;
  },
  "teacher.course-week-materials.post": ({ state, account, params, body, now }) => {
    const found = editable(state, account, params.courseId);
    if ("error" in found) return { error: found.error };
    const weekNumber = weekNumberOf(params.weekNumber);
    if (weekNumber === null) return { error: "not_found" };
    const isFile = body.fileName !== null || body.fileBase64 !== null;
    const isLink = body.url !== null;
    if (isFile === isLink) return { error: "invalid_input" };
    let mediaType: string | null = null;
    let bytes: Uint8Array | null = null;
    if (isFile) {
      if (body.fileName === null || body.fileBase64 === null) return { error: "invalid_input" };
      bytes = new Uint8Array(Buffer.from(body.fileBase64, "base64"));
      mediaType = recognise(body.fileName, bytes);
      if (mediaType === null) return { error: "invalid_input" };
    }
    const courseId = found.course.id;
    // ARH-S9b: a repeat answers with the plan as it is now and stores nothing.
    const key = requestKeyOf(
      state,
      account!.id,
      "teacher.course-week-materials.post",
      body.requestKey,
      [courseId, weekNumber, body.kind, body.title, body.fileName, body.fileBase64, body.url],
    );
    if (key.use === "other") return { error: "invalid_input" };
    if (key.use === "repeat") return { status: 200, body: planOf(state, courseId) } as never;
    const weeks = weeksOf(state, courseId);
    const week = weeks.get(weekNumber) ?? {
      weekNumber,
      title: null,
      startsOn: null,
      note: null,
      assignmentIds: [],
      materials: [],
    };
    if (week.materials.filter((m) => !m.removed).length >= MAX_MATERIALS)
      return { error: "invalid_input" };
    week.materials.push({
      materialId: nextMaterialId(weeks),
      kind: body.kind,
      title: body.title,
      fileName: body.fileName,
      mediaType,
      bytes,
      url: body.url,
      addedAt: now.toISOString(),
      removed: false,
    });
    key.remember();
    weeks.set(weekNumber, week);
    return { status: 200, body: planOf(state, courseId) } as never;
  },
  "teacher.course-week-materials.delete": ({ state, account, params }) => {
    const found = editable(state, account, params.courseId);
    if ("error" in found) return { error: found.error };
    const id = params.materialId.toLowerCase();
    const courseId = found.course.id;
    const material = UUID.test(id)
      ? [...weeksOf(state, courseId).values()]
          .flatMap((w) => w.materials)
          .find((m) => m.materialId === id && !m.removed)
      : undefined;
    if (material === undefined) return { error: "not_found" };
    material.removed = true;
    return { status: 200, body: planOf(state, courseId) } as never;
  },
  "student.course-weekly-plan.get": ({ state, account, params }) => {
    const course = findCourse(state, params.courseId);
    if (account === null) return { error: "unauthorized" };
    if (course === undefined || !isOpenStudent(course, account)) return { error: "not_found" };
    return {
      status: 200,
      headers: { "cache-control": "private, no-store" },
      body: planOf(state, course.id),
    } as never;
  },
  "course.weekly-plan-material.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const course = findCourse(state, params.courseId);
    if (
      course === undefined ||
      !(isOpenStudent(course, account) || readsAsTeacher(course, account))
    )
      return { error: "not_found" };
    const id = params.materialId.toLowerCase();
    const material = UUID.test(id)
      ? [...weeksOf(state, course.id).values()]
          .flatMap((w) => w.materials)
          .find((m) => m.materialId === id && !m.removed)
      : undefined;
    if (material === undefined || material.bytes === null || material.mediaType === null)
      return { error: "not_found" };
    const name = (material.fileName ?? "datoteka").replace(/["\\\r\n]/gu, "_");
    return {
      status: 200,
      headers: {
        "cache-control": "private, no-store",
        "content-disposition": `attachment; filename="${name}"`,
      },
      body: new Blob([material.bytes], { type: material.mediaType }),
    } as never;
  },
  // SRV-STU-GRADIVO-SVE: every material of the courses the caller is an open student member of,
  // in the order of student.enrollments.get; a file's url is its download path.
  "student.materials.list.get": ({ state, account }) => {
    if (account === null) return { error: "unauthorized" };
    const courses = state.courses
      .filter((course) => isOpenStudent(course, account))
      .sort((a, b) => a.name.localeCompare(b.name, "hr") || a.id.localeCompare(b.id))
      .map((course) => ({
        courseId: course.id,
        materials: planOf(state, course.id).weeks.flatMap((week) =>
          week.materials.map((m) => ({
            materialId: m.materialId,
            kind: m.kind,
            title: m.title,
            url: m.url ?? `/api/v1/courses/${course.id}/weekly-plan/materials/${m.materialId}`,
          })),
        ),
      }));
    return { status: 200, body: { courses } };
  },
};
