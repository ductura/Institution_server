// FAK-15-SRV on the dev fake server: the administrator reads and sets which faculty (unit) runs a
// course, until the first submission in it, and a course of a new year takes it over. Every course,
// unit and person is invented.
import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const ADMIN = "/api/v1/institution/admin";
const UNIT = "izmisljeni-filozofski";

async function setUp() {
  const state = createState();
  const admin = { ...(await signIn(state, "administrator")), ...ORIGIN };
  const list = (year = "2026/2027") =>
    send(state, `${ADMIN}/course-units?academicYear=${year}`, { method: "GET", headers: admin });
  const set = (unitId: string | null, runByUniversity: boolean, courseId: string = IDS.course) =>
    send(state, `${ADMIN}/courses/${courseId}/unit`, {
      method: "PUT",
      headers: admin,
      body: { unitId, runByUniversity },
    });
  const course = async (year?: string) =>
    ((await list(year)).json as { courses: { name: string }[] }).courses.find((c) =>
      c.name.startsWith("Seminar iz ekologije"),
    );
  return { state, admin, list, set, course };
}

describe("course units", () => {
  it("an undecided course is given a unit, then to the university", async () => {
    const { list, set, course } = await setUp();
    expect(contractProblems("institution.admin-course-units.get", await list())).toEqual([]);
    expect(await course()).toMatchObject({ unitId: null, runByUniversity: false });
    const made = await set(UNIT, false);
    expect(contractProblems("institution.admin-course-unit.put", made)).toEqual([]);
    expect(await course()).toMatchObject({ unitId: UNIT, changeable: true });
    expect((await set(null, true)).status).toBe(200);
    expect(await course()).toMatchObject({ unitId: null, runByUniversity: true });
  });

  it("refuses an unknown unit, a contradiction, an unknown course and another year", async () => {
    const { list, set } = await setUp();
    expect((await set("nepostojeci", false)).status).toBe(422);
    expect((await set(null, false)).status).toBe(422);
    expect((await set(UNIT, true)).status).toBe(422);
    expect((await set(UNIT, false, "00000000-0000-4000-8000-00000000dead")).status).toBe(404);
    expect((await list("2026/2028")).status).toBe(422);
  });

  it("a submission closes a decided course, not an undecided one", async () => {
    const { state, set, course } = await setUp();
    state.works[0]!.submittedRevisions = [1];
    expect(await course()).toMatchObject({ changeable: true });
    expect((await set(UNIT, false)).status).toBe(200);
    expect(await course()).toMatchObject({ changeable: false });
    expect((await set(null, true)).status).toBe(409);
    expect((await set(UNIT, false)).status).toBe(200);
  });

  it("a course of a new academic year takes over who runs it", async () => {
    const { state, admin, set, course } = await setUp();
    await set(UNIT, false);
    const opened = await send(state, `${ADMIN}/year-openings`, {
      method: "POST",
      headers: admin,
      body: { academicYear: "2027/2028", sourceCourseIds: [IDS.course] },
    });
    expect(opened.status).toBe(200);
    expect(await course("2027/2028")).toMatchObject({ unitId: UNIT });
  });
});
