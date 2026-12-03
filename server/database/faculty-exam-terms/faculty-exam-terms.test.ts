// SRV-ED-ROK-FAKULTETA: the port of the faculty's exam terms over a fake
// withActor: the checks of the table before the database, the codes of the
// database as outcomes, and a row outside its shape thrown. Values are invented.
import { describe, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";

import {
  createFacultyExamTerms,
  examTermOf,
  isExamTermDay,
  isExamTermName,
  isExamTermSource,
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
