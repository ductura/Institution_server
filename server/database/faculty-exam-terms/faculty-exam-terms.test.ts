// SRV-ED-ROK-FAKULTETA: the port of the faculty's exam terms over a fake
// withActor: the checks of the table before the database, the codes of the
// database as outcomes, and a row outside its shape thrown. Values are invented.
import { describe, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";

import {
  createFacultyExamTerms,
  examTermOf,
  examTermV2Of,
  isExamTermDay,
  isExamTermName,
  isExamTermNote,
  isExamTermSource,
  isExamTermV2Input,
  studentExamTermsOf,
  type ExamTermV2Input,
} from "./index.ts";

const TERM = "00000000-0000-4000-8000-0000000e7001";
const INPUT = {
  name: "Zimski ispitni rok",
  startsOn: "2027-01-25",
  sourceUrl: "https://fakultet.example.invalid/studij/ispitni-rokovi",
};

function fake(answer: (text: string, values: readonly unknown[]) => unknown) {
  const seen: { text: string; values: readonly unknown[] }[] = [];
  const withActor = (async (_token: unknown, fn: (tx: ActorTransaction) => unknown) =>
    fn({
      async query(text: string, values: readonly unknown[] = []) {
        seen.push({ text, values });
        return answer(text, values);
      },
    } as unknown as ActorTransaction)) as unknown as WithActor;
  return { store: createFacultyExamTerms(withActor), seen };
}
/** A database row: camelCase keys here, snake_case columns as the driver gives them. */
const columns = (values: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(values).map(([key, value]) => [
      key.replace(/[A-Z]/gu, (c) => `_${c.toLowerCase()}`),
      value,
    ]),
  );
const refusal = (code: string) => Object.assign(new Error("refused"), { code });

describe("the checks of the table", () => {
  it("accepts a name, a day and a source as the table does", () => {
    expect(isExamTermName("Zimski ispitni rok")).toBe(true);
    expect(isExamTermName("r".repeat(120))).toBe(true);
    for (const name of ["", " Rok", "Rok ", "Rok‮x", "Rok\nx", "r".repeat(121), "\ud800", "é"]) {
      expect(isExamTermName(name)).toBe(false);
    }
    expect(isExamTermDay("2028-02-29")).toBe(true);
    for (const day of [
      "2027-02-29",
      "2027-02-30",
      "2027-13-01",
      "1999-12-31",
      "2100-01-01",
      "2027-1-5",
    ]) {
      expect(isExamTermDay(day)).toBe(false);
    }
    expect(isExamTermSource("https://fakultet.example.invalid:8443/a?b=c#d")).toBe(true);
    for (const url of [
      "http://fakultet.example.invalid/",
      "https://user:secret@fakultet.example.invalid/",
      "https://fakultet.example.invalid/a b",
      "https://fakultet.example.invalid/čšž",
      "https://" + "a".repeat(2041),
      "javascript:alert(1)",
    ]) {
      expect(isExamTermSource(url)).toBe(false);
    }
  });
});

describe("the port", () => {
  it("adds a term and refuses invalid input without the database", async () => {
    const { store, seen } = fake(() => ({ rows: [columns({ termId: TERM })] }));
    expect(await store.add("t", INPUT)).toEqual({ status: "ok", value: TERM });
    expect(seen[0]!.values).toEqual([INPUT.name, INPUT.startsOn, INPUT.sourceUrl]);
    expect(await store.add("t", { ...INPUT, startsOn: "2027-02-30" })).toEqual({
      status: "invalid",
    });
    expect(await store.add("t", { ...INPUT, sourceUrl: "http://x.invalid" })).toEqual({
      status: "invalid",
    });
    expect(seen).toHaveLength(1);
  });

  it("maps the codes of the database and throws anything else", async () => {
    for (const [code, status] of [
      ["ZD401", "unauthenticated"],
      ["ZD403", "forbidden"],
      ["ZD404", "not_found"],
      ["ZD409", "conflict"],
      ["ZD422", "invalid"],
    ] as const) {
      const { store } = fake(() => {
        throw refusal(code);
      });
      expect(await store.add("t", INPUT)).toEqual({ status });
      expect(await store.withdraw("t", TERM)).toEqual({ status });
      expect(await store.list("t")).toEqual({ status });
    }
    const { store } = fake(() => {
      throw refusal("57014");
    });
    await expect(store.list("t")).rejects.toThrow("refused");
  });

  it("withdraws only a well formed id", async () => {
    const { store, seen } = fake(() => ({ rows: [{}] }));
    expect(await store.withdraw("t", TERM)).toEqual({ status: "ok", value: null });
    expect(await store.withdraw("t", "not-a-uuid")).toEqual({ status: "not_found" });
    expect(await store.withdraw("t", TERM.toUpperCase())).toEqual({ status: "not_found" });
    expect(seen).toHaveLength(1);
  });

  it("lists rows in the shape of the contract and throws on any other", async () => {
    const fields = { termId: TERM, ...INPUT, addedAt: "2026-12-01T09:00:00.000Z" };
    const row = columns(fields);
    const { store } = fake(() => ({ rows: [row] }));
    expect(await store.list("t")).toEqual({
      status: "ok",
      value: [{ termId: TERM, ...INPUT, addedAt: "2026-12-01T09:00:00.000Z" }],
    });
    for (const bad of [
      columns({ ...fields, termId: "x" }),
      columns({ ...fields, startsOn: "2027-02-30" }),
      columns({ ...fields, sourceUrl: "http://x.invalid" }),
      columns({ ...fields, addedAt: "2026-12-01" }),
      Object.create(row) as object,
      null,
    ]) {
      expect(() => examTermOf(bad)).toThrow();
    }
    const { store: broken } = fake(() => ({ rows: [{ ...row, name: "" }] }));
    await expect(broken.list("t")).rejects.toThrow();
    const { store: none } = fake(() => ({ rows: [] }));
    await expect(none.add("t", INPUT)).rejects.toThrow();
  });
});

// SRV-ROK-V2: the checks, the row shapes and the student's view of v2.
const PARENT = "00000000-0000-4000-8000-0000000e7002";
const V2: ExamTermV2Input = {
  name: "Zimski ispitni predrok",
  startsOn: "2027-01-18",
  endsOn: "2027-01-22",
  kind: "preterm",
  granularity: "period",
  parentTermId: null,
  scopeNote: null,
  sourceUrl: INPUT.sourceUrl,
};
const WINDOW: ExamTermV2Input = {
  ...V2,
  name: "Pisani dio",
  endsOn: "2027-01-19",
  granularity: "written_window",
  parentTermId: PARENT,
};

describe("the note and the v2 input", () => {
  it("accepts a note as the table does", () => {
    expect(isExamTermNote("n".repeat(500))).toBe(true);
    expect(isExamTermNote("Kolegiji zimskog semestra; svi studiji.")).toBe(true);
    for (const note of [
      "n".repeat(501),
      " note",
      "note ",
      "note\u202ex",
      "note\u2067x",
      "note\nx",
      "",
      "\ud800",
      "e\u0301",
      42,
      null,
    ]) {
      expect(isExamTermNote(note)).toBe(false);
    }
  });

  it("checks a v2 input without any other row", () => {
    expect(isExamTermV2Input(V2)).toBe(true);
    expect(isExamTermV2Input({ ...V2, endsOn: V2.startsOn })).toBe(true);
    expect(isExamTermV2Input(WINDOW)).toBe(true);
    expect(isExamTermV2Input({ ...V2, scopeNote: "n".repeat(500) })).toBe(true);
    expect(isExamTermV2Input({ ...V2, startsOn: "2000-02-29", endsOn: "2000-03-01" })).toBe(true);
    const refused: Partial<ExamTermV2Input>[] = [
      { startsOn: "2027-01-22", endsOn: "2027-01-18" },
      { granularity: "written_window" },
      { parentTermId: PARENT },
      { kind: "weekly" as unknown as ExamTermV2Input["kind"] },
      { granularity: "day" as unknown as ExamTermV2Input["granularity"] },
      { endsOn: "2027-02-29", startsOn: "2027-02-01" },
      { startsOn: "2027-02-29", endsOn: "2027-03-01" },
      { scopeNote: "" },
      { scopeNote: "n".repeat(501) },
      { name: "" },
      { sourceUrl: "http://fakultet.example.invalid/x" },
    ];
    for (const change of refused) {
      expect([change, isExamTermV2Input({ ...V2, ...change })]).toEqual([change, false]);
    }
  });
});

describe("the v2 port", () => {
  it("adds without the database when the input is invalid and passes the values in order", async () => {
    const { store, seen } = fake(() => ({ rows: [columns({ termId: TERM })] }));
    expect(await store.addV2("t", WINDOW)).toEqual({ status: "ok", value: TERM });
    expect(seen[0]!.values).toEqual([
      WINDOW.name,
      WINDOW.startsOn,
      WINDOW.endsOn,
      WINDOW.kind,
      WINDOW.granularity,
      PARENT,
      null,
      WINDOW.sourceUrl,
    ]);
    expect(await store.addV2("t", { ...V2, endsOn: "2027-01-01" })).toEqual({ status: "invalid" });
    expect(await store.addV2("t", { ...WINDOW, parentTermId: "not-a-uuid" })).toEqual({
      status: "not_found",
    });
    expect(seen).toHaveLength(1);
    const { store: none } = fake(() => ({ rows: [] }));
    await expect(none.addV2("t", V2)).rejects.toThrow();
  });

  it("maps the database's codes for the three v2 calls", async () => {
    for (const [code, status] of [
      ["ZD403", "forbidden"],
      ["ZD404", "not_found"],
      ["ZD409", "conflict"],
      ["ZD422", "invalid"],
    ] as const) {
      const { store } = fake(() => {
        throw refusal(code);
      });
      expect(await store.addV2("t", V2)).toEqual({ status });
      expect(await store.listV2("t")).toEqual({ status });
      expect(await store.studentV2("t")).toEqual({ status });
    }
  });
});

/** The database column is parent_id; the contract's key is parentTermId. */
const expected = ({ parentId, ...rest }: Record<string, unknown>) => ({
  ...rest,
  parentTermId: parentId,
});
const V2_ROW = {
  termId: TERM,
  parentId: null,
  name: V2.name,
  startsOn: V2.startsOn,
  endsOn: V2.endsOn,
  kind: "preterm",
  granularity: "period",
  sourceUrl: INPUT.sourceUrl,
  scopeNote: null,
  addedAt: "2026-12-01T09:00:00.000Z",
};

describe("examTermV2Of", () => {
  it("accepts a row in the shape, and a legacy row with a null end and kind", () => {
    expect(examTermV2Of(columns(V2_ROW))).toEqual(expected(V2_ROW));
    const legacy = { ...V2_ROW, endsOn: null, kind: null };
    expect(examTermV2Of(columns(legacy))).toEqual(expected(legacy));
    const note = { ...V2_ROW, scopeNote: "Svi studiji." };
    expect(examTermV2Of(columns(note))).toEqual(expected(note));
  });

  it("throws on a row outside the shape", () => {
    for (const bad of [
      { ...V2_ROW, endsOn: null },
      { ...V2_ROW, kind: null },
      { ...V2_ROW, kind: "weekly" },
      { ...V2_ROW, granularity: "day" },
      { ...V2_ROW, parentId: "x" },
      { ...V2_ROW, endsOn: "2027-02-29" },
      { ...V2_ROW, scopeNote: "" },
      { ...V2_ROW, addedAt: "2026-12-01" },
    ]) {
      expect(() => examTermV2Of(columns(bad))).toThrow();
    }
    expect(() => examTermV2Of(null)).toThrow();
  });

  it("lists through the port and throws on a bad row", async () => {
    const { store } = fake(() => ({ rows: [columns(V2_ROW)] }));
    expect(await store.listV2("t")).toEqual({ status: "ok", value: [expected(V2_ROW)] });
    const { store: broken } = fake(() => ({ rows: [columns({ ...V2_ROW, endsOn: null })] }));
    await expect(broken.listV2("t")).rejects.toThrow();
  });
});

const P1 = "00000000-0000-4000-8000-0000000e7011";
const P2 = "00000000-0000-4000-8000-0000000e7012";
const W1 = "00000000-0000-4000-8000-0000000e7021";
const W2 = "00000000-0000-4000-8000-0000000e7022";
const viewRow = (values: Record<string, unknown>) =>
  columns({
    termId: P1,
    parentId: null,
    name: "Zimski ispitni rok",
    startsOn: "2027-02-01",
    endsOn: "2027-02-26",
    kind: "regular",
    granularity: "period",
    sourceUrl: INPUT.sourceUrl,
    scopeNote: null,
    state: "current",
    rankNo: 1,
    ...values,
  });
const windowRow = (values: Record<string, unknown>) =>
  viewRow({
    termId: W1,
    parentId: P1,
    name: "Pisani dio, 1. termin",
    startsOn: "2027-02-01",
    endsOn: "2027-02-05",
    kind: "regular",
    granularity: "written_window",
    state: "current",
    ...values,
  });

describe("studentExamTermsOf", () => {
  it("answers nothing for no rows", () => {
    expect(studentExamTermsOf([])).toEqual({ primary: null, alsoCurrent: [] });
  });

  it("puts the first period as primary, the others by rank, and windows under their period in order", () => {
    const rows = [
      // deliberately out of order
      windowRow({
        termId: W2,
        name: "Pisani dio, 2. termin",
        startsOn: "2027-02-15",
        endsOn: "2027-02-19",
        state: "upcoming",
        rankNo: 2,
      }),
      viewRow({
        termId: P2,
        name: "Izvanredni rok",
        startsOn: "2027-02-10",
        endsOn: "2027-02-12",
        kind: "extraordinary",
        rankNo: 2,
        scopeNote: "Samo uz najavu.",
      }),
      windowRow({}),
      viewRow({}),
    ];
    const view = studentExamTermsOf(rows);
    expect(view.primary).toEqual({
      name: "Zimski ispitni rok",
      startsOn: "2027-02-01",
      endsOn: "2027-02-26",
      kind: "regular",
      state: "current",
      sourceUrl: INPUT.sourceUrl,
      scopeNote: null,
      writtenWindows: [
        {
          name: "Pisani dio, 1. termin",
          startsOn: "2027-02-01",
          endsOn: "2027-02-05",
          state: "current",
          sourceUrl: INPUT.sourceUrl,
          scopeNote: null,
        },
        {
          name: "Pisani dio, 2. termin",
          startsOn: "2027-02-15",
          endsOn: "2027-02-19",
          state: "upcoming",
          sourceUrl: INPUT.sourceUrl,
          scopeNote: null,
        },
      ],
    });
    expect(view.alsoCurrent).toHaveLength(1);
    expect(view.alsoCurrent[0]).toMatchObject({
      name: "Izvanredni rok",
      kind: "extraordinary",
      scopeNote: "Samo uz najavu.",
      writtenWindows: [],
    });
  });

  it("keeps a legacy period with no end and kind, and an upcoming primary alone", () => {
    const view = studentExamTermsOf([viewRow({ endsOn: null, kind: null, state: "upcoming" })]);
    expect(view.primary).toMatchObject({ endsOn: null, kind: null, state: "upcoming" });
    expect(view.alsoCurrent).toEqual([]);
  });

  it("throws, never a partial answer, on rows outside the view's rules", () => {
    const outside: [string, unknown[]][] = [
      ["a window whose period is not listed", [viewRow({}), windowRow({ parentId: P2 })]],
      ["two rank 1 periods", [viewRow({}), viewRow({ termId: P2 })]],
      ["a gap in the ranks", [viewRow({ rankNo: 2 })]],
      [
        "an upcoming period at rank 2",
        [viewRow({}), viewRow({ termId: P2, rankNo: 2, state: "upcoming" })],
      ],
      ["an ended state", [viewRow({ state: "ended" })]],
      ["a window with no end", [viewRow({}), windowRow({ endsOn: null })]],
      ["a window marked a period", [viewRow({}), windowRow({ granularity: "period" })]],
      ["a period marked a window", [viewRow({ granularity: "written_window" })]],
      ["a rank of 0", [viewRow({ rankNo: 0 })]],
      ["a rank as text", [viewRow({ rankNo: "1" })]],
      ["an end without a kind", [viewRow({ kind: null })]],
      ["not a row", [null]],
    ];
    for (const [what, rows] of outside) {
      expect(() => studentExamTermsOf(rows), what).toThrow();
    }
  });

  it("reads the view through the port", async () => {
    const { store, seen } = fake(() => ({ rows: [viewRow({}), windowRow({})] }));
    const answer = await store.studentV2("t");
    expect(answer.status).toBe("ok");
    expect(seen[0]!.text).toContain("student_faculty_exam_terms_v2");
    const { store: broken } = fake(() => ({ rows: [windowRow({})] }));
    await expect(broken.studentV2("t")).rejects.toThrow();
  });
});
