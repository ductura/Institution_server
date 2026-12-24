// The administrator opens an academic year on the dev fake server
// (institution.admin-year-opening-preview.post, institution.admin-year-openings.post). The preview
// lists the courses of the year before (name, holder, AI policy, group names) with an action per
// row and stores nothing; confirming creates the chosen rows with action create, empty. The fake
// keeps the settings empty: it has no versioned settings.
import { randomUUID } from "node:crypto";

import { isMergedAway, readName } from "./course-openings-routes.ts";
import type { Handlers } from "./server.ts";
import type { Course, State } from "./state.ts";

type Row = {
  sourceCourseId: string;
  name: string;
  aiPolicy: Course["aiPolicy"];
  holderId: string | null;
  groups: string[];
  action: "create" | "exists" | "same_name" | "no_holder";
  courseId: string | null;
};

/** The year before, or null if the text is not YYYY/YYYY+1 from 2000. */
function sourceYearOf(year: string): string | null {
  const m = /^(\d{4})\/(\d{4})$/u.exec(year);
  if (m === null) return null;
  const from = Number(m[1]);
  if (from < 2000 || Number(m[2]) !== from + 1) return null;
  return `${from - 1}/${from}`;
}

function buildRows(state: State, year: string, sourceYear: string): Row[] {
  const sources = state.courses
    .filter((c) => c.academicYear === sourceYear && !isMergedAway(state, c.id))
    .sort((a, b) => readName(a.name).localeCompare(readName(b.name)) || a.id.localeCompare(b.id));
  const seen = new Set<string>();
  return sources.map((c) => {
    const key = readName(c.name);
    const existing = state.courses.find(
      (x) => x.academicYear === year && readName(x.name) === key && !isMergedAway(state, x.id),
    );
    const holderId = c.holderId === "" ? null : c.holderId;
    const action: Row["action"] =
      existing !== undefined
        ? "exists"
        : seen.has(key)
          ? "same_name"
          : holderId === null
            ? "no_holder"
            : "create";
    seen.add(key);
    return {
      sourceCourseId: c.id,
      name: c.name,
      aiPolicy: c.aiPolicy,
      holderId,
      groups: c.groups.map((g) => g.name),
      action,
      courseId: existing?.id ?? null,
    };
  });
}

const SETTINGS = { facultyRules: [], milestoneTemplate: null, workTemplates: [] };

export const YEAR_OPENINGS_HANDLERS: Handlers = {
  "institution.admin-year-opening-preview.post": ({ state, account, body }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const sourceYear = sourceYearOf(body.academicYear);
    if (sourceYear === null) return { error: "invalid_input" };
    return {
      status: 200,
      body: {
        academicYear: body.academicYear,
        sourceYear,
        courses: buildRows(state, body.academicYear, sourceYear),
        settings: SETTINGS,
      },
    };
  },
  "institution.admin-year-openings.post": ({ state, account, body }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const sourceYear = sourceYearOf(body.academicYear);
    if (sourceYear === null) return { error: "invalid_input" };
    const chosen = body.sourceCourseIds.map((id) => id.toLowerCase());
    if (new Set(chosen).size !== chosen.length) return { error: "invalid_input" };
    const rows = buildRows(state, body.academicYear, sourceYear);
    const picked = rows.filter((r) => chosen.includes(r.sourceCourseId));
    if (picked.length !== chosen.length) return { error: "not_found" };
    if (picked.some((r) => r.action === "same_name" || r.action === "no_holder"))
      return { error: "conflict" };
    const courses = picked.map((row) => {
      if (row.action === "create") {
        const id = randomUUID();
        // FAK-15-SRV: the new course is run by who runs its source.
        const { unitId, runByUniversity } = state.courses.find((c) => c.id === row.sourceCourseId)!;
        state.courses.push({
          ...(unitId === undefined ? {} : { unitId }),
          ...(runByUniversity === undefined ? {} : { runByUniversity }),
          id,
          name: row.name,
          academicYear: body.academicYear,
          aiPolicy: row.aiPolicy,
          holderId: row.holderId!,
          createdBy: account.id,
          studentIds: [],
          groups: row.groups.map((name) => ({
            id: randomUUID(),
            name,
            teacherIds: [],
            studentIds: [],
          })),
          codes: [],
          removed: [],
        });
        return { sourceCourseId: row.sourceCourseId, courseId: id };
      }
      return { sourceCourseId: row.sourceCourseId, courseId: row.courseId! };
    });
    return { status: 200, body: { academicYear: body.academicYear, courses } };
  },
};
