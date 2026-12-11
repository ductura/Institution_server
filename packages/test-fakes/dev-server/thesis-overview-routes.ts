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
