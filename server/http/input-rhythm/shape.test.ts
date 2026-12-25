// PIL-P1-RITAM-SRV, P-1 rule 4: the contracts of the rhythm of typing take and
// give gaps in milliseconds, at most 130 per burst, and the switch; never a
// key, a content or a measure derived from the gaps. All values are invented.
import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";

import { RHYTHM_MAX_GAP_MS, ROUTES } from "../../contracts/index.ts";

const IDS = [
  "work.input-rhythm.post",
  "work.input-rhythm.get",
  "work.input-rhythm.delete",
  "work.input-rhythm-setting.get",
  "teacher.input-rhythm.get",
  "teacher.input-rhythm.put",
  "teacher.input-rhythm.delete",
  "teacher.course-input-rhythm.get",
  "teacher.course-input-rhythm.put",
];
const routeOf = (id: string) => ROUTES.find((route) => route.id === id)!;
const FORBIDDEN =
  /key(code|stroke|name)?\b|"keys?"|speed|wpm|cpm|average|"mean"|median|"rate"|velocity|profile|stddev|variance|"content"/i;

// ARH-S9b: the only field with "key" in its name is the id of one sent request, never a pressed key;
// it leaves this check only as the shared field that the other routes use too.
const REQUEST_KEY = JSON.stringify(
  (
    routeOf("work.origin-changes.post").request.body as unknown as {
      properties: { requestKey: unknown };
    }
  ).properties.requestKey,
);
const withoutRequestKey = (schema: unknown) =>
  JSON.stringify(schema, (name, value: unknown) =>
    name === "requestKey" && JSON.stringify(value) === REQUEST_KEY ? undefined : value,
  );

describe("input rhythm contracts", () => {
  it("no request or answer names a key, a content or a derived measure", () => {
    for (const id of IDS) {
      const route = routeOf(id);
      expect(withoutRequestKey([route.request, route.responses]), id).not.toMatch(FORBIDDEN);
    }
  });

  it("only the write takes the request key", () => {
    const taking = IDS.filter((id) => JSON.stringify(routeOf(id).request).includes("requestKey"));
    expect(taking).toEqual(["work.input-rhythm.post"]);
  });

  it("a burst is 1 to 130 whole gaps in milliseconds and nothing else", () => {
    const body = routeOf("work.input-rhythm.post").request.body!;
    expect(Value.Check(body, { gapsMs: [120, 80, 4000] })).toBe(true);
    expect(Value.Check(body, { gapsMs: Array(130).fill(5) })).toBe(true);
    expect(Value.Check(body, { gapsMs: Array(131).fill(5) })).toBe(false);
    expect(Value.Check(body, { gapsMs: [] })).toBe(false);
    expect(Value.Check(body, { gapsMs: [1.5] })).toBe(false);
    expect(Value.Check(body, { gapsMs: [5], keyCode: 65 })).toBe(false);
    expect(Value.Check(body, { gapsMs: [5], key: "a" })).toBe(false);
    expect(Value.Check(body, { gapsMs: ["a"] })).toBe(false);
  });

  it("each gap is bounded in the contract itself, 0 to one hour", () => {
    const body = routeOf("work.input-rhythm.post").request.body!;
    expect(Value.Check(body, { gapsMs: [0, RHYTHM_MAX_GAP_MS] })).toBe(true);
    expect(Value.Check(body, { gapsMs: [-1] })).toBe(false);
    expect(Value.Check(body, { gapsMs: [RHYTHM_MAX_GAP_MS + 1] })).toBe(false);
    expect(JSON.stringify(body)).toContain(`"maximum":${RHYTHM_MAX_GAP_MS}`);
    expect(JSON.stringify(body)).toContain('"minimum":0');
  });

  it("the answers hold no key and no derived speed", () => {
    const bursts = routeOf("work.input-rhythm.get").responses[0]!.body!;
    const burst = {
      id: "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c51",
      gapsMs: [5],
      recordedAt: "2026-11-22T10:00:00.000Z",
    };
    expect(Value.Check(bursts, { bursts: [burst] })).toBe(true);
    expect(Value.Check(bursts, { bursts: [{ ...burst, keyCode: 65 }] })).toBe(false);
    expect(Value.Check(bursts, { bursts: [{ ...burst, speedWpm: 40 }] })).toBe(false);
    expect(Value.Check(bursts, { bursts: [burst], averageGapMs: 5 })).toBe(false);
    const recorded = routeOf("work.input-rhythm.post").responses[0]!.body!;
    expect(Value.Check(recorded, { recorded: true, speed: 1 })).toBe(false);
  });

  it("only the owner writes; the teacher and, for a faculty, the administrator switch", () => {
    expect(routeOf("work.input-rhythm.post").access).toBe("student_owner");
    expect(routeOf("work.input-rhythm.delete").access).toBe("student_owner");
    expect(routeOf("work.input-rhythm-setting.get").method).toBe("GET");
    expect(routeOf("teacher.input-rhythm.put").access).toBe("course_teacher");
    expect(
      ROUTES.filter((route) => route.path.includes("input-rhythm") && route.method !== "GET").map(
        (route) => route.id,
      ),
    ).toEqual([
      "work.input-rhythm.post",
      "work.input-rhythm.delete",
      "teacher.input-rhythm.put",
      "teacher.input-rhythm.delete",
      "teacher.course-input-rhythm.put",
      "institution.admin-rhythm-unit.put",
    ]);
    expect(routeOf("institution.admin-rhythm-unit.put").access).toBe("institution_admin");
    expect(routeOf("teacher.input-rhythm.delete").access).toBe("course_teacher");
    expect(routeOf("teacher.course-input-rhythm.put").access).toBe("course_teacher");
  });

  it("the state names its level, and nothing else is added", () => {
    const state = routeOf("work.input-rhythm-setting.get").responses[0]!.body!;
    const base = { enabled: false, changedBy: { role: "teacher", name: null } };
    const at = { changedAt: "2026-11-23T10:00:00.000Z" };
    for (const source of ["assignment", "course"]) {
      expect(Value.Check(state, { ...base, ...at, source })).toBe(true);
    }
    expect(
      Value.Check(state, { enabled: true, source: "default", changedBy: null, changedAt: null }),
    ).toBe(true);
    expect(Value.Check(state, { ...base, ...at })).toBe(true);
    const faculty = { enabled: false, changedBy: null, ...at };
    expect(Value.Check(state, { ...faculty, offByFaculty: true })).toBe(true);
    expect(Value.Check(state, { ...faculty, offByFaculty: false })).toBe(false);
    expect(Value.Check(state, { ...faculty, source: "faculty" })).toBe(false);
    expect(Value.Check(state, { ...base, ...at, source: "student" })).toBe(false);
    expect(Value.Check(state, { ...base, ...at, source: "course", courseId: "x" })).toBe(false);
  });
});
