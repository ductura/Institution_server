// The exam term proposals of the dev fake server: load, retry, supersede, confirm
// into the v2 terms, reject and who may. Every account and link is invented.
import { describe, expect, it } from "vitest";

import { FACULTY_EXAM_TERM_PROPOSAL_HANDLERS } from "./faculty-exam-term-proposal-routes.ts";
import { FACULTY_EXAM_TERM_HANDLERS } from "./faculty-exam-term-routes.ts";
import type { State } from "./state.ts";

const STUDENT = { id: "izmisljeni-student-1", roles: ["student"] };
const ADMIN = { id: "izmisljeni-administrator-1", roles: ["institution_admin"] };
const SOURCE = "https://fakultet.example.invalid/akademski-kalendar.pdf";
const NOW = new Date("2026-12-04T10:00:00.000Z");
const FIRST = "00000000-0000-4000-9000-000000000001";

type Reply = {
  status?: number;
  body?: { added?: number; unchanged?: number; superseded?: number; termId?: string } & {
    proposals?: { name: string; granularity: string; endsOn: string; parent: unknown }[];
    terms?: { termId: string; name: string; parentTermId: string | null }[];
  };
  error?: string;
};
const run = (
  handlers: Record<string, unknown>,
  state: State,
  id: string,
  account: unknown,
  input: { body?: unknown; params?: unknown; query?: Record<string, string> } = {},
): Reply =>
  (handlers[id] as (ctx: unknown) => Reply)({
    state,
    account,
    query: {},
    params: {},
    body: undefined,
    now: NOW,
    ...input,
  });
const call = (state: State, name: string, account: unknown, input = {}) =>
  run(
    FACULTY_EXAM_TERM_PROPOSAL_HANDLERS,
    state,
    `institution.faculty-exam-term-proposals.${name}`,
    account,
    input,
  );

const period = {
  faculty: "fak",
  id: "fak-winter",
  name: "Zimski ispitni rok",
  startsOn: "2027-02-01",
  endsOn: "2027-02-26",
  kind: "regular",
  granularity: "period",
  sourceUrl: SOURCE,
};
const windowTerm = {
  faculty: "fak",
  id: "fak-winter-w1",
  name: "Zimski ispitni rok, pisani dio",
  startsOn: "2027-02-01",
  endsOn: "2027-02-05",
  kind: "regular",
  granularity: "written_window",
  parentId: "fak-winter",
  sourceUrl: SOURCE,
};
const doc = (terms: unknown[], extra: Record<string, unknown> = {}) => ({
  schema: "ductura-local-calendar-proposal/1",
  timezone: "Europe/Zagreb",
  facultyKey: "fak",
  tool: "alat-rok-skupljac/1",
  sources: [{ url: SOURCE, sha256: "ab".repeat(32), fetchedAt: "2026-12-04T00:30:00.000Z" }],
  faculties: [{ key: "fak", name: "Filozofski fakultet Primjer", sourceUrl: SOURCE }],
  terms,
  ...extra,
});
const load = (state: State, body: unknown, account: unknown = ADMIN) =>
  call(state, "post", account, { body });
const confirm = (state: State, proposalId: string) =>
  call(state, "confirm.post", ADMIN, { params: { proposalId } });

describe("the dev fake exam term proposals", () => {
  it("load, list a period before its window, and answer a retry as unchanged", () => {
    const state = {} as State;
    expect(load(state, doc([windowTerm, period])).body).toEqual({
      added: 2,
      unchanged: 0,
      superseded: 0,
    });
    const list = call(state, "get", ADMIN).body?.proposals;
    expect(list?.map((p) => p.granularity)).toEqual(["period", "written_window"]);
    expect(list?.[1]?.parent).toEqual({ name: "Zimski ispitni rok", startsOn: "2027-02-01" });
    expect(list?.[0]?.parent).toBeNull();
    expect(load(state, doc([period, windowTerm])).body).toEqual({
      added: 0,
      unchanged: 2,
      superseded: 0,
    });
  });

  it("supersede the pending proposal of a changed term", () => {
    const state = {} as State;
    load(state, doc([period]));
    expect(load(state, doc([{ ...period, endsOn: "2027-02-28" }])).body).toEqual({
      added: 1,
      unchanged: 0,
      superseded: 1,
    });
    const list = call(state, "get", ADMIN).body?.proposals;
    expect(list?.map((p) => p.endsOn)).toEqual(["2027-02-28"]);
    expect(confirm(state, FIRST)).toEqual({ error: "conflict" });
  });

  it("refuse an invalid load and load nothing", () => {
    const state = {} as State;
    const bad = [
      doc([period], { facultyKey: "drugi" }),
      doc([{ ...period, sourceUrl: "https://fakultet.example.invalid/nije-dohvaceno" }]),
      doc([{ ...period, startsOn: "2027-02-30" }]),
      doc([period, { ...windowTerm, endsOn: "2027-03-05" }]),
      doc([windowTerm]),
      doc([period, { ...period, id: "fak-winter-2" }]),
    ];
    for (const body of bad) expect(load(state, body)).toEqual({ error: "invalid_input" });
    const mixed = doc([period, { ...windowTerm, startsOn: "2027-02-30" }]);
    expect(load(state, mixed)).toEqual({ error: "invalid_input" });
    expect(call(state, "get", ADMIN).body?.proposals).toEqual([]);
  });

  it("refuse a name or note the real adapter refuses (422), as isExamTermProposalInput", () => {
    const state = {} as State;
    const bad = [
      doc([{ ...period, name: "Zimski rok " }]),
      doc([{ ...period, name: " Zimski rok" }]),
      doc([{ ...period, name: "Zimski rok\u0007" }]),
      doc([{ ...period, name: "Zimski rok ‮" }]),
      doc([{ ...period, name: "Zimski rok é" }]),
      doc([{ ...period, name: "Z\uD800" }]),
      doc([{ ...period, name: "" }]),
      doc([{ ...period, name: "r".repeat(121) }]),
      doc([{ ...period, scopeNote: "" }]),
      doc([{ ...period, scopeNote: "Samo preddiplomski " }]),
      doc([{ ...period, scopeNote: "Samo\u0000preddiplomski" }]),
      doc([{ ...period, scopeNote: "n".repeat(501) }]),
      doc([period, { ...windowTerm, name: "Pisani dio⁦" }]),
    ];
    for (const body of bad) expect(load(state, body)).toEqual({ error: "invalid_input" });
    expect(call(state, "get", ADMIN).body?.proposals).toEqual([]);
    const fine = doc([{ ...period, name: "r".repeat(120), scopeNote: `Samo ${"n".repeat(495)}` }]);
    expect(load(state, fine).body?.added).toBe(1);
    expect(confirm(state, FIRST).body?.termId).toEqual(expect.any(String));
  });

  it("confirm into a v2 term, answer a retry with it, and refuse a window before its period", () => {
    const state = {} as State;
    load(state, doc([period, windowTerm]));
    const windowId = "00000000-0000-4000-9000-000000000002";
    expect(confirm(state, windowId)).toEqual({ error: "conflict" });
    const first = confirm(state, FIRST);
    expect(first.status).toBe(200);
    expect(confirm(state, FIRST).body?.termId).toBe(first.body?.termId);
    const win = confirm(state, windowId);
    const terms = run(
      FACULTY_EXAM_TERM_HANDLERS,
      state,
      "institution.faculty-exam-terms.second.get",
      ADMIN,
    ).body?.terms;
    expect(terms?.map((t) => t.termId)).toEqual([first.body?.termId, win.body?.termId]);
    expect(terms?.[1]?.parentTermId).toBe(first.body?.termId);
    expect(call(state, "get", ADMIN).body?.proposals).toEqual([]);
  });

  it("link an identical standing term and refuse a different one", () => {
    const state = {} as State;
    const standing = {
      name: period.name,
      startsOn: period.startsOn,
      endsOn: period.endsOn,
      kind: "regular",
      sourceUrl: SOURCE,
    };
    const made = run(
      FACULTY_EXAM_TERM_HANDLERS,
      state,
      "institution.faculty-exam-terms.second.post",
      ADMIN,
      { body: standing },
    );
    load(state, doc([period]));
    expect(confirm(state, FIRST).body?.termId).toBe(made.body?.termId);
    const other = {} as State;
    run(FACULTY_EXAM_TERM_HANDLERS, other, "institution.faculty-exam-terms.second.post", ADMIN, {
      body: { ...standing, endsOn: "2027-02-20" },
    });
    load(other, doc([period]));
    expect(confirm(other, FIRST)).toEqual({ error: "conflict" });
  });

  it("confirm a window only inside its standing period's days, as the database does", () => {
    const state = {} as State;
    run(FACULTY_EXAM_TERM_HANDLERS, state, "institution.faculty-exam-terms.second.post", ADMIN, {
      body: {
        name: period.name,
        startsOn: period.startsOn,
        endsOn: "2027-02-20",
        kind: "regular",
        sourceUrl: SOURCE,
      },
    });
    const late = { ...windowTerm, id: "fak-winter-w2", name: "Kasni termin" };
    load(
      state,
      doc([period, windowTerm, { ...late, startsOn: "2027-02-22", endsOn: "2027-02-24" }]),
    );
    const listed = call(state, "get", ADMIN).body as unknown as {
      proposals: { proposalId: string; name: string }[];
    };
    const idOf = (name: string) => listed.proposals.find((p) => p.name === name)!.proposalId;
    expect(confirm(state, idOf("Kasni termin"))).toEqual({ error: "conflict" });
    expect(confirm(state, idOf(windowTerm.name)).status).toBe(200);
  });

  it("link a standing term that differs only in its source and note, as the database does", () => {
    const state = {} as State;
    const made = run(
      FACULTY_EXAM_TERM_HANDLERS,
      state,
      "institution.faculty-exam-terms.second.post",
      ADMIN,
      {
        body: {
          name: period.name,
          startsOn: period.startsOn,
          endsOn: period.endsOn,
          kind: "regular",
          scopeNote: "Uneseno ručno.",
          sourceUrl: "https://drugi-izvor.example.invalid/rokovi",
        },
      },
    );
    load(state, doc([period]));
    expect(confirm(state, FIRST).body?.termId).toBe(made.body?.termId);
  });

  it("reject once, again as a retry, and refuse a confirmed one", () => {
    const state = {} as State;
    load(state, doc([period, windowTerm]));
    const reject = (proposalId: string) =>
      call(state, "reject.post", ADMIN, { params: { proposalId } });
    expect(reject(FIRST)).toEqual({ status: 204 });
    expect(reject(FIRST)).toEqual({ status: 204 });
    expect(confirm(state, FIRST)).toEqual({ error: "conflict" });
    expect(call(state, "get", ADMIN).body?.proposals?.length).toBe(1);
    // A rejected term is not proposed again until its source changes.
    expect(load(state, doc([period, windowTerm])).body?.unchanged).toBe(2);
    const second = "00000000-0000-4000-9000-000000000002";
    expect(confirm(state, second)).toEqual({ error: "conflict" });
    load(state, doc([{ ...period, id: "x" }]));
  });

  it("answer 404 for an unknown or malformed id, and 409 to reject a confirmed one", () => {
    const state = {} as State;
    load(state, doc([period]));
    for (const proposalId of ["00000000-0000-4000-9000-0000000000ff", "x"]) {
      expect(confirm(state, proposalId)).toEqual({ error: "not_found" });
      expect(call(state, "reject.post", ADMIN, { params: { proposalId } })).toEqual({
        error: "not_found",
      });
    }
    confirm(state, FIRST);
    expect(call(state, "reject.post", ADMIN, { params: { proposalId: FIRST } })).toEqual({
      error: "conflict",
    });
  });

  it("refuse no session, a non-administrator and a query", () => {
    const state = {} as State;
    const params = { proposalId: FIRST };
    expect(call(state, "get", null)).toEqual({ error: "unauthorized" });
    expect(load(state, doc([period]), null)).toEqual({ error: "unauthorized" });
    expect(call(state, "get", STUDENT)).toEqual({ error: "forbidden" });
    expect(load(state, doc([period]), STUDENT)).toEqual({ error: "forbidden" });
    expect(call(state, "confirm.post", STUDENT, { params })).toEqual({ error: "forbidden" });
    expect(call(state, "reject.post", STUDENT, { params })).toEqual({ error: "forbidden" });
    expect(call(state, "get", ADMIN, { query: { a: "b" } })).toEqual({ error: "invalid_input" });
  });
});
