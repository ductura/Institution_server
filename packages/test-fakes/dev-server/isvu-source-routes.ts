// The trial ISVU source on the dev fake server (SRV-V22-ISVU-POPIS; contracts
// institution.isvu-courses.get and institution.isvu-roster-imports.post). Only
// the administrator. The fake's handlers answer synchronously, so it holds a
// small invented source of its own in the shape of the server's synthetic
// adapter (server/external/isvu: invented courses and students, no network, no
// secret); the setting of the one fake institution is `mock`. The preview is
// the fake's roster import preview of the source's rows, so a student without
// an account is unknown_account and an enrolled one already_enrolled, as on
// the real server.
import { FAKE_AAI_IDENTIFIERS, ROSTER_IMPORT_HANDLERS } from "./roster-import-routes.ts";
import type { Handlers } from "./server.ts";
import { teachesCourse, type State } from "./state.ts";

type Person = {
  readonly identifier: string;
  readonly givenName: string;
  readonly familyName: string;
};
const person = (user: string, givenName: string, familyName: string): Person => ({
  identifier: `${user}@demo.ductus.test`,
  givenName,
  familyName,
});
const COURSES = [
  {
    sourceCourseKey: "SYN-101",
    name: "Izmišljeni seminar iz ekologije grada",
    academicYear: "2026/2027",
    roster: [
      person("demo-student", "Lucija", "Đaković"),
      person("demo-student-12", "Marko", "Ljubić"),
      person("demo-izvor-1", "Ela", "Probić"),
    ],
  },
  {
    sourceCourseKey: "SYN-201",
    name: "Izmišljeni seminar iz prošlogodišnje teme",
    academicYear: "2025/2026",
    roster: [person("demo-izvor-2", "Tin", "Uzorak")],
  },
] as const;
const ACADEMIC_YEAR = /^\d{4}\/\d{4}$/;
const quoted = (cell: string) => `"${cell.replace(/"/g, '""')}"`;
const csvOf = (rows: readonly Person[]) =>
  [
    "identifikator;ime;prezime",
    ...rows.map((r) => [r.identifier, r.givenName, r.familyName].map(quoted).join(";")),
  ].join("\r\n") + "\r\n";

// The teacher's export of grades (NF-N-ISVU-OCJ-SRV; teacher.isvu-grades-preview.post and
// teacher.isvu-grades-confirm.post): a preview held in this state for 30 minutes, and a
// confirmation that is idempotent by its requestKey. Nothing is stored outside the state.
const GRADE_PREVIEW_MS = 30 * 60 * 1000;
type GradePreview = {
  readonly courseId: string;
  readonly teacherId: string;
  readonly expiresAt: Date;
  readonly sent: number;
  confirmed: { readonly requestKey: string; readonly confirmedAt: string } | null;
};
const gradePreviews = new WeakMap<State, Map<string, GradePreview>>();
const previewsOf = (state: State) => {
  let found = gradePreviews.get(state);
  if (found === undefined) gradePreviews.set(state, (found = new Map()));
  return found;
};

/** The id of the n-th (from 1) grade preview of a fake state. */
export const fakeGradeExportId = (n: number): string =>
  `e0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export const ISVU_SOURCE_HANDLERS: Handlers = {
  "teacher.isvu-grades-preview.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const course = state.courses.find((c) => c.id === params.courseId.toLowerCase());
    if (course === undefined) return { error: "not_found" };
    if (!teachesCourse(course, account)) return { error: "forbidden" };
    const ids = body.grades.map((g) => g.studentId.toLowerCase());
    if (new Set(ids).size !== ids.length) return { error: "invalid_input" };
    if (body.assignmentId !== undefined && body.assignmentId !== null) {
      const assignment = state.assignments.find(
        (a) => a.id === body.assignmentId!.toLowerCase() && a.courseId === course.id,
      );
      if (assignment === undefined) return { error: "not_found" };
      if (assignment.content.isPractice === true) return { error: "practice_assignment" };
    }
    const source = COURSES.find((one) => one.sourceCourseKey === body.sourceCourseKey);
    if (source === undefined) return { error: "not_found" };
    const listed = new Set(source.roster.map((one) => one.identifier));
    const rows = body.grades.map((g, at) => {
      const student = state.accounts.find((a) => a.id === ids[at]);
      const open =
        student !== undefined &&
        course.studentIds.includes(student.id) &&
        !course.removed.includes(student.id);
      const ready = open && listed.has(FAKE_AAI_IDENTIFIERS[student.key]);
      return {
        studentId: ids[at]!,
        grade: g.grade,
        rowStatus: ready ? ("ready" as const) : ("not_enrolled" as const),
      };
    });
    const ready = rows.filter((row) => row.rowStatus === "ready").length;
    const exportId = fakeGradeExportId(previewsOf(state).size + 1);
    const expiresAt = new Date(now.getTime() + GRADE_PREVIEW_MS);
    previewsOf(state).set(exportId, {
      courseId: course.id,
      teacherId: account.id,
      expiresAt,
      sent: ready,
      confirmed: null,
    });
    return {
      status: 200,
      body: {
        exportId,
        mode: "mock",
        expiresAt: expiresAt.toISOString(),
        counts: { ready, notEnrolled: rows.length - ready },
        rows,
      },
    };
  },
  "teacher.isvu-grades-confirm.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const course = state.courses.find((c) => c.id === params.courseId.toLowerCase());
    if (course === undefined) return { error: "not_found" };
    if (!teachesCourse(course, account)) return { error: "forbidden" };
    const held = previewsOf(state).get(params.exportId.toLowerCase());
    if (held === undefined || held.courseId !== course.id || held.teacherId !== account.id) {
      return { error: "not_found" };
    }
    const key = body.requestKey.toLowerCase();
    if (held.confirmed !== null) {
      if (held.confirmed.requestKey !== key) return { error: "already_confirmed" };
      return {
        status: 200,
        body: {
          sent: held.sent,
          mode: "mock",
          confirmedAt: held.confirmed.confirmedAt,
          replayed: true,
        },
      };
    }
    if (held.expiresAt.getTime() <= now.getTime()) return { error: "import_expired" };
    held.confirmed = { requestKey: key, confirmedAt: now.toISOString() };
    return {
      status: 200,
      body: {
        sent: held.sent,
        mode: "mock",
        confirmedAt: held.confirmed.confirmedAt,
        replayed: false,
      },
    };
  },

  "institution.isvu-courses.get": ({ account, header, query }) => {
    const site = header("sec-fetch-site");
    if (site !== undefined && site !== "same-origin") return { error: "forbidden" };
    if (account === null) return { error: "unauthorized" };
    const year = query.academicYear;
    if (Object.keys(query).length !== 1 || typeof year !== "string" || !ACADEMIC_YEAR.test(year)) {
      return { error: "invalid_input" };
    }
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const courses = COURSES.filter((course) => course.academicYear === year).map((course) => ({
      sourceCourseKey: course.sourceCourseKey,
      name: course.name,
      academicYear: course.academicYear,
      enrolledCount: course.roster.length,
    }));
    return { status: 200, body: { mode: "mock", courses } };
  },
  "institution.isvu-roster-imports.post": (context) => {
    const { account, body } = context;
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const course = COURSES.find((one) => one.sourceCourseKey === body.sourceCourseKey);
    if (course === undefined) return { error: "not_found" };
    const delegate = ROSTER_IMPORT_HANDLERS["institution.roster-imports.post"]!;
    return delegate({
      ...context,
      body: { source: "isvu", csv: csvOf(course.roster) },
    } as never) as never;
  },
};
