// The faculty exam terms of the dev fake server: add, retry, conflict, an
// invalid day, list order, withdrawal and who may. Every account is invented.
import { describe, expect, it } from "vitest";

import { FACULTY_EXAM_TERM_HANDLERS } from "./faculty-exam-term-routes.ts";
import type { State } from "./state.ts";

const STUDENT = { id: "izmisljeni-student-1", roles: ["student"] };
const ADMIN = { id: "izmisljeni-administrator-1", roles: ["institution_admin"] };
const SOURCE = "https://fakultet.example.invalid/rokovi";
const NOW = new Date("2026-12-03T10:00:00.000Z");

const call = (
  state: State,
  id: string,
  account: unknown,
  input: {
    body?: unknown;
    params?: unknown;
    query?: Record<string, string>;
    now?: Date;
  } = {},
): {
  status?: number;
  body?: {
    termId?: string;
    terms?: Record<string, unknown>[] & { name: string }[];
    primary?: { name: string; state: string; writtenWindows: { name: string }[] } | null;
    alsoCurrent?: { name: string }[];
  };
  error?: string;
} =>
  (
    FACULTY_EXAM_TERM_HANDLERS[id as keyof typeof FACULTY_EXAM_TERM_HANDLERS] as (
      ctx: unknown,
    ) => never
  )({ state, account, query: {}, params: {}, body: undefined, now: NOW, ...input });

const post = (state: State, body: unknown, account: unknown = ADMIN) =>
  call(state, "institution.faculty-exam-terms.post", account, { body });

describe("the dev fake faculty exam terms", () => {
  it("add a term, answer a retry with the same id and refuse another source", () => {
    const state = {} as State;
    const body = { name: "Zimski ispitni rok", startsOn: "2027-02-01", sourceUrl: SOURCE };
    const first = post(state, body);
    expect(first.status).toBe(201);
    expect(post(state, body).body?.termId).toBe(first.body?.termId);
    expect(post(state, { ...body, sourceUrl: `${SOURCE}/drugi` })).toEqual({ error: "conflict" });
  });

  it("refuse a day that does not exist", () => {
    const body = { name: "Zimski ispitni rok", startsOn: "2027-02-30", sourceUrl: SOURCE };
    expect(post({} as State, body)).toEqual({ error: "invalid_input" });
  });

  it("list by day then name, and withdraw once", () => {
    const state = {} as State;
    post(state, { name: "Ljetni ispitni rok", startsOn: "2027-06-15", sourceUrl: SOURCE });
    const winter = post(state, {
      name: "Zimski ispitni rok",
      startsOn: "2027-02-01",
      sourceUrl: SOURCE,
    });
    const list = call(state, "institution.faculty-exam-terms.get", ADMIN);
    expect(list.body?.terms?.map((t) => t.name)).toEqual([
      "Zimski ispitni rok",
      "Ljetni ispitni rok",
    ]);
    const params = { termId: winter.body?.termId };
    expect(call(state, "institution.faculty-exam-terms.delete", ADMIN, { params })).toEqual({
      status: 204,
    });
    expect(call(state, "institution.faculty-exam-terms.delete", ADMIN, { params })).toEqual({
      error: "not_found",
    });
    expect(
      call(state, "institution.faculty-exam-terms.delete", ADMIN, { params: { termId: "x" } }),
    ).toEqual({ error: "not_found" });
  });

  it("refuse an account that is not an administrator, and a query", () => {
    const state = {} as State;
    const body = { name: "Zimski ispitni rok", startsOn: "2027-02-01", sourceUrl: SOURCE };
    expect(post(state, body, STUDENT)).toEqual({ error: "forbidden" });
    expect(call(state, "institution.faculty-exam-terms.get", STUDENT)).toEqual({
      error: "forbidden",
    });
    expect(
      call(state, "institution.faculty-exam-terms.delete", STUDENT, { params: { termId: "x" } }),
    ).toEqual({ error: "forbidden" });
    expect(call(state, "institution.faculty-exam-terms.get", ADMIN, { query: { a: "b" } })).toEqual(
      { error: "invalid_input" },
    );
  });

  describe("v2", () => {
    const V2 = "institution.faculty-exam-terms.second";
    const period = {
      name: "Zimski ispitni rok",
      startsOn: "2027-02-01",
      endsOn: "2027-02-14",
      kind: "regular",
      sourceUrl: SOURCE,
    };
    const post2 = (state: State, body: unknown, account: unknown = ADMIN) =>
      call(state, `${V2}.post`, account, { body });
    const list2 = (state: State) => call(state, `${V2}.get`, ADMIN).body?.terms ?? [];
    const student = (state: State, now: string) =>
      call(state, `${V2}.student.get`, STUDENT, { now: new Date(now) });

    it("add a period and list it with the v2 fields; retry gives the same id", () => {
      const state = {} as State;
      const first = post2(state, { ...period, scopeNote: "Prva godina" });
      expect(first.status).toBe(201);
      expect(post2(state, { ...period, scopeNote: "Prva godina" }).body?.termId).toBe(
        first.body?.termId,
      );
      expect(list2(state)).toEqual([
        {
          termId: first.body?.termId,
          parentTermId: null,
          name: period.name,
          startsOn: period.startsOn,
          endsOn: period.endsOn,
          kind: "regular",
          granularity: "period",
          sourceUrl: SOURCE,
          scopeNote: "Prva godina",
          addedAt: NOW.toISOString(),
        },
      ]);
    });

    it("refuse a changed end with 409 and a reversed interval with 422", () => {
      const state = {} as State;
      post2(state, period);
      expect(post2(state, { ...period, endsOn: "2027-02-15" })).toEqual({ error: "conflict" });
      expect(post2(state, { ...period, name: "Drugi", endsOn: "2027-01-31" })).toEqual({
        error: "invalid_input",
      });
    });

    it("check the parent of a written window", () => {
      const state = {} as State;
      const parent = post2(state, period).body?.termId;
      const win = {
        name: "Pisani dio",
        startsOn: "2027-02-02",
        endsOn: "2027-02-03",
        kind: "regular",
        granularity: "written_window",
        parentTermId: parent,
        sourceUrl: SOURCE,
      };
      expect(post2(state, { ...win, startsOn: "2027-01-30" })).toEqual({ error: "invalid_input" });
      expect(post2(state, { ...win, endsOn: "2027-02-20" })).toEqual({ error: "invalid_input" });
      expect(
        post2(state, { ...win, parentTermId: "00000000-0000-4000-8000-0000000000ff" }),
      ).toEqual({ error: "not_found" });
      expect(post2(state, { ...win, granularity: "period" })).toEqual({ error: "invalid_input" });
      expect(post2(state, win).status).toBe(201);
    });

    it("v1 conflicts with a v2 term of the same day and name, even with the same source", () => {
      const state = {} as State;
      post2(state, period);
      expect(
        post(state, { name: period.name, startsOn: period.startsOn, sourceUrl: SOURCE }),
      ).toEqual({ error: "conflict" });
    });

    it("withdraw a period together with its windows", () => {
      const state = {} as State;
      const parent = post2(state, period).body?.termId;
      post2(state, {
        name: "Pisani dio",
        startsOn: "2027-02-02",
        endsOn: "2027-02-03",
        kind: "regular",
        granularity: "written_window",
        parentTermId: parent,
        sourceUrl: SOURCE,
      });
      expect(list2(state)).toHaveLength(2);
      call(state, "institution.faculty-exam-terms.delete", ADMIN, { params: { termId: parent } });
      expect(list2(state)).toEqual([]);
    });

    it("keep the admin guards of v1", () => {
      const state = {} as State;
      expect(post2(state, period, STUDENT)).toEqual({ error: "forbidden" });
      expect(post2(state, period, null)).toEqual({ error: "unauthorized" });
      expect(call(state, `${V2}.get`, ADMIN, { query: { a: "b" } })).toEqual({
        error: "invalid_input",
      });
    });

    it("show the student the current periods first, then upcoming, with windows", () => {
      const state = {} as State;
      post(state, { name: "Stariji rok", startsOn: "2027-02-10", sourceUrl: SOURCE });
      post(state, { name: "Prosli rok", startsOn: "2027-01-01", sourceUrl: SOURCE });
      const upcoming = {
        ...period,
        name: "Kasniji rok",
        startsOn: "2027-03-01",
        endsOn: "2027-03-05",
      };
      post2(state, upcoming);
      const current = post2(state, period).body?.termId;
      post2(state, { ...period, name: "Istodobni rok", endsOn: "2027-02-20" });
      for (const [name, startsOn, endsOn] of [
        ["Pisani B", "2027-02-05", "2027-02-06"],
        ["Pisani A", "2027-02-03", "2027-02-04"],
        ["Pisani prosli", "2027-02-01", "2027-02-02"],
      ]) {
        post2(state, {
          name,
          startsOn,
          endsOn,
          kind: "regular",
          granularity: "written_window",
          parentTermId: current,
          sourceUrl: SOURCE,
        });
      }
      // 2027-02-03 in Zagreb is 23:30 UTC the day before.
      const view = student(state, "2027-02-02T23:30:00.000Z");
      expect(view.status).toBe(200);
      expect(view.body?.primary?.name).toBe("Zimski ispitni rok");
      expect(view.body?.primary?.state).toBe("current");
      expect(view.body?.primary?.writtenWindows.map((w) => w.name)).toEqual([
        "Pisani A",
        "Pisani B",
      ]);
      expect(view.body?.alsoCurrent?.map((p) => p.name)).toEqual(["Istodobni rok"]);
      expect(JSON.stringify(view.body)).not.toContain("termId");
      // Legacy term: current only on its first day, never after.
      const legacyDay = student(state, "2027-02-10T10:00:00.000Z");
      expect(legacyDay.body?.alsoCurrent?.map((p) => p.name)).toContain("Stariji rok");
      const after = student(state, "2027-03-02T10:00:00.000Z");
      expect(after.body?.primary?.name).toBe("Kasniji rok");
      expect(after.body?.alsoCurrent).toEqual([]);
      expect(student(state, "2028-01-01T10:00:00.000Z").body).toEqual({
        primary: null,
        alsoCurrent: [],
      });
    });

    it("answer 404 to a non-student, 401 without a session and 422 to a query", () => {
      const state = {} as State;
      expect(call(state, `${V2}.student.get`, ADMIN)).toEqual({ error: "not_found" });
      expect(call(state, `${V2}.student.get`, null)).toEqual({ error: "unauthorized" });
      expect(call(state, `${V2}.student.get`, STUDENT, { query: { a: "b" } })).toEqual({
        error: "invalid_input",
      });
    });
  });
});
