// RITAM-ROK-SRV on the dev fake server: the administrator switches the rhythm of typing off for the
// faculty of a course, above the teacher's switch, and back on. Every course, unit and person is
// invented.
import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const SWITCH = "/api/v1/institution/admin/input-rhythm";
const RHYTHM = `/api/v1/works/${IDS.document}/input-rhythm`;
const TEACHER = `/api/v1/teacher/assignments/${IDS.assignment}/input-rhythm`;

async function setUp() {
  const state = createState();
  const as = async (who: Parameters<typeof signIn>[1]) => ({
    ...(await signIn(state, who)),
    ...ORIGIN,
  });
  const [admin, teacher, student] = [
    await as("administrator"),
    await as("nastavnik"),
    await as("student"),
  ];
  const read = (path: string, headers: Record<string, string>) =>
    send(state, path, { method: "GET", headers });
  const set = (unitId: string | null, enabled: boolean) =>
    send(state, SWITCH, { method: "PUT", headers: admin, body: { unitId, enabled } });
  const type = () =>
    send(state, RHYTHM, { method: "POST", headers: student, body: { gapsMs: [120, 90] } });
  return { state, admin, teacher, student, read, set, type };
}

describe("rhythm units", () => {
  it("off holds for the student and the teacher alike, and nothing recorded is lost", async () => {
    const { state, teacher, student, admin, read, set, type } = await setUp();
    expect((await type()).json).toEqual({ recorded: true });
    const done = await set(null, false);
    expect(contractProblems("institution.admin-rhythm-unit.put", done)).toEqual([]);
    const list = await read(SWITCH, admin);
    expect(contractProblems("institution.admin-rhythm-units.get", list)).toEqual([]);
    expect((list.json as { units: unknown[] }).units.at(-1)).toMatchObject({
      unitId: null,
      enabled: false,
    });

    expect((await type()).json).toEqual({ recorded: false });
    const states = [await read(`${RHYTHM}/setting`, student), await read(TEACHER, teacher)];
    expect(states[0]!.json).toMatchObject({ enabled: false, offByFaculty: true, changedBy: null });
    expect(states[0]!.json).not.toHaveProperty("source");
    expect(states[1]!.json).toEqual(states[0]!.json);
    expect((await read(RHYTHM, teacher)).json).toEqual({ bursts: [] });

    // The teacher's own switch is kept, and holds again once the faculty lets it.
    const own = await send(state, TEACHER, {
      method: "PUT",
      headers: teacher,
      body: { enabled: true },
    });
    expect(own.json).toEqual(states[1]!.json);
    expect((await set(null, true)).status).toBe(200);
    expect((await read(TEACHER, teacher)).json).toMatchObject({
      enabled: true,
      source: "assignment",
    });
    expect((await read(RHYTHM, student)).json).toMatchObject({ bursts: [{ gapsMs: [120, 90] }] });
  });

  it("a unit holds only for its own courses, and an unknown one is refused", async () => {
    const { state, student, read, set } = await setUp();
    expect((await set("primjer-filozofski", false)).status).toBe(200);
    expect((await read(`${RHYTHM}/setting`, student)).json).toMatchObject({ enabled: true });
    state.courses.find((c) => c.id === IDS.course)!.unitId = "primjer-filozofski";
    expect((await read(`${RHYTHM}/setting`, student)).json).toMatchObject({ offByFaculty: true });
    expect((await set("nepostojeci", false)).status).toBe(422);
  });

  it("only an administrator reads or changes it", async () => {
    const { state, teacher, read } = await setUp();
    expect((await read(SWITCH, teacher)).status).toBe(403);
    const body = { unitId: null, enabled: false };
    expect((await send(state, SWITCH, { method: "PUT", headers: teacher, body })).status).toBe(403);
  });
});
