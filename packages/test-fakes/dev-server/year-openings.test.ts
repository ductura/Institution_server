// The administrator previews the opening of the next academic year and confirms the courses they
// chose (dev fake server). Every course and text is invented.
import { describe, expect, it } from "vitest";

import { createState } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const PREVIEW = "/api/v1/institution/admin/year-openings/preview";
const OPEN = "/api/v1/institution/admin/year-openings";

type Preview = {
  courses: { sourceCourseId: string; name: string; action: string; courseId: string | null }[];
};
type Opened = { courses: { sourceCourseId: string; courseId: string }[] };

async function setUp() {
  const state = createState();
  const admin = { ...(await signIn(state, "administrator")), ...ORIGIN };
  const preview = (academicYear = "2027/2028", headers: Record<string, string> = admin) =>
    send(state, PREVIEW, { method: "POST", headers, body: { academicYear } });
  const open = (
    sourceCourseIds: string[],
    academicYear = "2027/2028",
    headers: Record<string, string> = admin,
  ) => send(state, OPEN, { method: "POST", headers, body: { academicYear, sourceCourseIds } });
  return { state, preview, open };
}

describe("year opening preview", () => {
  it("lists the courses of the year before and stores nothing", async () => {
    const { state, preview } = await setUp();
    const before = state.courses.length;
    const res = await preview();
    expect(res.status).toBe(200);
    expect(contractProblems("institution.admin-year-opening-preview.post", res)).toEqual([]);
    const { courses } = res.json as Preview;
    expect(courses).toHaveLength(
      state.courses.filter((c) => c.academicYear === "2026/2027").length,
    );
    expect(courses.every((c) => c.action === "create" && c.courseId === null)).toBe(true);
    expect(state.courses).toHaveLength(before);
    expect((await preview()).json).toEqual(res.json);
  });

  it("marks a course the new year already has as exists", async () => {
    const { state, preview } = await setUp();
    const known = state.courses.find((c) => c.academicYear === "2026/2027")!;
    const id = "00000000-0000-4000-8000-000000510113";
    state.courses.push({ ...known, id, academicYear: "2027/2028" });
    const { courses } = (await preview()).json as Preview;
    expect(courses.find((c) => c.name === known.name)).toMatchObject({
      action: "exists",
      courseId: id,
    });
  });

  it("marks a course without a holder as no_holder", async () => {
    const { state, preview } = await setUp();
    const known = state.courses.find((c) => c.academicYear === "2026/2027")!;
    state.courses[state.courses.indexOf(known)] = { ...known, holderId: "" };
    const { courses } = (await preview()).json as Preview;
    expect(courses.find((c) => c.sourceCourseId === known.id)?.action).toBe("no_holder");
  });

  it("refuses a bad year with 422, a non-administrator with 403 and no session with 401", async () => {
    const { state, preview } = await setUp();
    expect((await preview("2027/2029")).status).toBe(422);
    expect((await preview("1999/2000")).status).toBe(422);
    const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
    expect((await preview("2027/2028", teacher)).status).toBe(403);
    expect((await preview("2027/2028", ORIGIN)).status).toBe(401);
  });
});

describe("year opening", () => {
  it("creates the chosen courses and answers the same pairs again", async () => {
    const { state, preview, open } = await setUp();
    const { courses } = (await preview()).json as Preview;
    const ids = courses.map((c) => c.sourceCourseId);
    const before = state.courses.length;
    const res = await open(ids);
    expect(res.status).toBe(200);
    expect(contractProblems("institution.admin-year-openings.post", res)).toEqual([]);
    const done = res.json as Opened;
    expect(done.courses.map((c) => c.sourceCourseId)).toEqual(ids);
    expect(state.courses).toHaveLength(before + ids.length);
    const made = state.courses.find((c) => c.id === done.courses[0]!.courseId)!;
    expect(made.academicYear).toBe("2027/2028");
    expect(made.studentIds).toEqual([]);
    const again = await open([...ids].reverse().map((i) => i.toUpperCase()));
    expect(again.status).toBe(200);
    expect(contractProblems("institution.admin-year-openings.post", again)).toEqual([]);
    expect(again.json).toEqual(done);
    expect(state.courses).toHaveLength(before + ids.length);
  });

  it("answers 422 for a duplicated id, 404 for an unknown one and 409 for a row that cannot be created", async () => {
    const { state, preview, open } = await setUp();
    const { courses } = (await preview()).json as Preview;
    const id = courses[0]!.sourceCourseId;
    expect((await open([id, id.toUpperCase()])).status).toBe(422);
    const before = state.courses.length;
    expect((await open([id, "00000000-0000-4000-8000-000000999999"])).status).toBe(404);
    const known = state.courses.find((c) => c.id === id)!;
    state.courses[state.courses.indexOf(known)] = { ...known, holderId: "" };
    const res = await open([id]);
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ error: "conflict" });
    expect(state.courses).toHaveLength(before);
  });

  it("refuses a bad year with 422, a non-administrator with 403 and no session with 401", async () => {
    const { state, open } = await setUp();
    const id = "00000000-0000-4000-8000-000000510101";
    expect((await open([id], "2027/2029")).status).toBe(422);
    const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
    expect((await open([id], "2027/2028", teacher)).status).toBe(403);
    expect((await open([id], "2027/2028", ORIGIN)).status).toBe(401);
  });
});
