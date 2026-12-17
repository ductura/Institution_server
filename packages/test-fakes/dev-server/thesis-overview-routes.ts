import type { Handlers } from "./server.ts";

// SRV-V16-POPIS-FAKULTET: the theses of the faculty for the registrar's office,
// on invented data only. The dev server has no mentorship of a work, so every
// work is taken as a master thesis of its student under the first teacher, with
// no defence date, no topic and no committee (the real server reads those from
// the thesis records). Same shape, same order (by id here, as no work has a
// date), same paging by an opaque key as the real route.

const DEFAULT_LIMIT = 50;

const encode = (documentId: string) => Buffer.from(documentId, "utf8").toString("base64url");
const decode = (key: string) => Buffer.from(key, "base64url").toString("utf8");

// NF-A-IZVJESCE-DEKANAT-SRV: the counts for the dean's office. The dev server has
// no mentorship, course year or exam term of a work, so the only groups are the
// master theses and the stage "none" (every work); a count below five is "<5",
// as on the real server. Same shape, JSON and CSV.
const small = (n: number) => (n >= 5 ? n : ("<5" as const));
const YEAR = /^(\d{4})\/(\d{4})$/;
const yearOk = (year: string | undefined) => {
  if (year === undefined) return true;
  const match = YEAR.exec(year);
  return match !== null && Number(match[2]) === Number(match[1]) + 1;
};

const WEEK = /^(\d{4})-W(\d{2})$/;
const PROGRAMMES = new Set(["undergraduate", "graduate", "integrated", "unknown"]);

/** The Monday of an ISO week, or null when there is no such week. */
function weekStart(week: string): Date | null {
  const match = WEEK.exec(week);
  if (match === null) return null;
  const year = Number(match[1]);
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const monday = new Date(jan4.getTime() - ((jan4.getUTCDay() + 6) % 7) * 86_400_000);
  const start = new Date(monday.getTime() + (Number(match[2]) - 1) * 7 * 86_400_000);
  const check = new Date(start.getTime() + 3 * 86_400_000);
  return check.getUTCFullYear() === year && Number(match[2]) >= 1 ? start : null;
}

/** The works the filtered report counts, or the refusal, in the order of the real route. */
function filteredWorks(
  all: number,
  account: { roles: readonly string[] } | null,
  query: Record<string, string> | undefined,
) {
  if (account === null) return { error: "unauthorized" as const };
  if (!account.roles.includes("institution_admin")) return { error: "forbidden" as const };
  if (!yearOk(query?.academicYear)) return { error: "invalid_input" as const };
  if (query?.week !== undefined) {
    const start = weekStart(query.week);
    // Only a week that has ended before the current one.
    if (start === null || start.getTime() + 7 * 86_400_000 > Date.now())
      return { error: "invalid_input" as const };
  }
  const programme = query?.studyProgramme;
  if (programme !== undefined && !PROGRAMMES.has(programme))
    return { error: "invalid_input" as const };
  return programme === undefined || programme === "unknown" ? all : 0;
}

const csv = (file: string, lines: string[]) => ({
  status: 200 as const,
  headers: { "content-disposition": `attachment; filename="${file}.csv"` },
  body: new Blob([`\uFEFF${lines.join("\r\n")}\r\n`], { type: "text/csv; charset=utf-8" }),
});

export const THESIS_OVERVIEW_HANDLERS: Handlers = {
  "institution.thesis-report.get": ({ state, account, query }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    if (!yearOk(query?.academicYear)) return { error: "invalid_input" };
    const works = state.works.length;
    return {
      status: 200,
      body: {
        minimumGroup: 5 as const,
        academicYears: [],
        workTypes:
          works === 0
            ? []
            : [
                {
                  workType: "master_thesis" as const,
                  works: small(works),
                  submitted: "<5" as const,
                  defended: "<5" as const,
                },
              ],
        stages: works === 0 ? [] : [{ stage: "none" as const, works: small(works) }],
        examTerms: [],
      },
    };
  },
  "institution.thesis-report-csv.get": ({ state, account, query }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    if (!yearOk(query?.academicYear)) return { error: "invalid_input" };
    const works = state.works.length;
    const lines = ["dimension;group;startsOn;works;submitted;defended;courses;activeAssignments"];
    if (works > 0) {
      lines.push(
        `workType;master_thesis;;${small(works)};<5;<5;;`,
        `stage;none;;${small(works)};;;;`,
      );
    }
    return {
      status: 200,
      headers: { "content-disposition": 'attachment; filename="thesis-report.csv"' },
      body: new Blob([`\uFEFF${lines.join("\r\n")}\r\n`], { type: "text/csv; charset=utf-8" }),
    };
  },
  // SRV-IZVJESCA-USTANOVE-DODATAK: the report by week and study programme, and
  // its totals. The dev server has no history and no level of study, so a week
  // that has ended gives the state now and every work is of the programme
  // "unknown"; another programme has no work. Courses are none here.
  "institution.thesis-report-filtered.get": ({ state, account, query }) => {
    const works = filteredWorks(state.works.length, account, query);
    if (typeof works !== "number") return works;
    return {
      status: 200,
      body: {
        minimumGroup: 5 as const,
        academicYears: [],
        workTypes:
          works === 0
            ? []
            : [
                {
                  workType: "master_thesis" as const,
                  works: small(works),
                  submitted: "<5" as const,
                  defended: "<5" as const,
                },
              ],
        stages: works === 0 ? [] : [{ stage: "none" as const, works: small(works) }],
        examTerms: [],
      },
    };
  },
  "institution.thesis-report-filtered-csv.get": ({ state, account, query }) => {
    const works = filteredWorks(state.works.length, account, query);
    if (typeof works !== "number") return works;
    const lines = ["dimension;group;startsOn;works;submitted;defended;courses;activeAssignments"];
    if (works > 0)
      lines.push(
        `workType;master_thesis;;${small(works)};<5;<5;;`,
        `stage;none;;${small(works)};;;;`,
      );
    return csv("thesis-report", lines);
  },
  "institution.thesis-report-totals-csv.get": ({ state, account, query }) => {
    const works = filteredWorks(state.works.length, account, query);
    if (typeof works !== "number") return works;
    return csv("thesis-report-totals", [
      "academicYear;week;studyProgramme;works;submitted;defended;courses;activeAssignments",
      `${query?.academicYear ?? "all"};${query?.week ?? "now"};${query?.studyProgramme ?? "all"};${small(works)};<5;<5;<5;<5`,
    ]);
  },
  "institution.thesis-overview.get": ({ state, account, query }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const stage = query?.stage ?? null;
    const limit = query?.limit === undefined ? DEFAULT_LIMIT : Number(query.limit);
    const after = query?.after === undefined ? null : decode(query.after);
    const mentor = state.accounts.find((entry) => entry.roles.includes("teacher"));
    const name = (id: string) => {
      const person = state.accounts.find((entry) => entry.id === id);
      return person === undefined
        ? null
        : { givenName: person.givenName, familyName: person.familyName };
    };
    // Only the "none" stage exists here: nothing sets another one.
    const all =
      stage === null || stage === "none"
        ? [...state.works].sort((a, b) => a.documentId.localeCompare(b.documentId))
        : [];
    const rest = after === null ? all : all.filter((work) => work.documentId > after);
    const page = rest.slice(0, limit);
    return {
      status: 200,
      body: {
        works: page.map((work) => ({
          documentId: work.documentId,
          workType: "master_thesis" as const,
          mentorName: mentor === undefined ? null : name(mentor.id),
          studentName: name(work.studentId),
          stage: "none" as const,
          defenseAt: null,
          topicState: "none" as const,
          committeeSize: 0,
        })),
        next: rest.length > limit && page.length > 0 ? encode(page.at(-1)!.documentId) : null,
      },
    };
  },
};
