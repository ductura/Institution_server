// EF-217 on the dev fake server: a teacher of the course switches an analytic
// off, it is answered to nobody any more, the student reads which are shown,
// and it does not go on again once a student confirmed the notice meanwhile.
// Every course, work and person is invented.
import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const COURSE = `/api/v1/teacher/courses/${IDS.course}/analytics`;
const STUDENT = `/api/v1/student/assignments/${IDS.assignment}/analytics`;
const WORK = `/api/v1/works/${IDS.document}`;
const COMPUTED = [
  `${WORK}/origin-composition`,
  `${WORK}/origin-composition/v2`,
  `${WORK}/origin-shares`,
  `${WORK}/origin-thresholds`,
  `${WORK}/origin-thresholds/v2`,
];

async function setUp() {
  const state = createState();
  const as = async (who: Parameters<typeof signIn>[1]) => ({
    ...(await signIn(state, who)),
    ...ORIGIN,
  });
  const [teacher, student, admin] = [
    await as("nastavnik"),
    await as("student"),
    await as("administrator"),
  ];
  const read = (path: string, headers: Record<string, string>) =>
    send(state, path, { method: "GET", headers });
  const set = (kind: string, enabled: boolean, headers = teacher) =>
    send(state, COURSE, { method: "PUT", headers, body: { kind, enabled } });
  const shown = async () =>
    (
      (await read(STUDENT, student)).json as { analytics: { kind: string; shown: boolean }[] }
    ).analytics
      .filter((a) => a.shown)
      .map((a) => a.kind);
  return { state, teacher, student, admin, read, set, shown };
}

describe("course analytics", () => {
  it("off holds for the teacher and the student alike, with what is computed from it", async () => {
    const { teacher, student, read, set, shown } = await setUp();
    expect(await shown()).toEqual(["origin_composition", "review_flags", "input_rhythm"]);
    for (const path of COMPUTED) expect((await read(path, teacher)).status, path).toBe(200);

    const done = await set("origin_composition", false);
    expect(contractProblems("teacher.course-analytics.put", done)).toEqual([]);
    expect(done.json).toMatchObject({
      analytics: [
        { kind: "origin_composition", enabled: false, shown: false },
        { kind: "review_flags", enabled: true, shown: false, changedBy: null },
        { kind: "autotyper_flag", enabled: true, shown: false },
      ],
    });
    for (const headers of [teacher, student])
      for (const path of [...COMPUTED, `${WORK}/review-flags`])
        expect((await read(path, headers)).status, path).toBe(404);
    // The record itself is still there.
    expect((await read(`${WORK}/origin-segments`, student)).status).toBe(200);
    expect(await shown()).toEqual(["input_rhythm"]);

    expect((await set("origin_composition", true)).status).toBe(200);
    for (const path of COMPUTED) expect((await read(path, student)).status, path).toBe(200);
  });

  it("does not go on again once a student confirmed the notice while it was off", async () => {
    const { state, student, set } = await setUp();
    expect((await set("review_flags", false)).status).toBe(200);
    const assignment = state.assignments.find((a) => a.id === IDS.assignment)!;
    const confirmed = await send(
      state,
      `/api/v1/institution/assignments/${IDS.assignment}/acknowledgment`,
      {
        method: "POST",
        headers: student,
        body: { versionNo: assignment.version, fingerprint: "0".repeat(64) },
      },
    );
    expect(confirmed.status).toBe(200);
    expect((await set("review_flags", true)).status).toBe(409);
    expect((await set("review_flags", false)).status).toBe(200);
    expect((await set("origin_composition", false)).status).toBe(200);
  });

  it("only a teacher of the course reads or changes it, only a student reads the list", async () => {
    const { teacher, student, admin, read, set } = await setUp();
    for (const headers of [student, admin]) {
      expect((await read(COURSE, headers)).status).toBe(404);
      expect((await set("review_flags", false, headers)).status).toBe(404);
    }
    for (const headers of [teacher, admin]) expect((await read(STUDENT, headers)).status).toBe(404);
  });
});
