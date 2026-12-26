// The saved point port over a fake withActor: the one statement and its
// parameters, the outcomes, the refusals, every malformed answer and the name
// refused before the database. Every value is invented.
import { describe, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";

import { createRevisionPoint, isPointName, POINT_NAME_LIMIT } from "./index.ts";

const TOKEN = "izmisljeni-token-studenta-00000000000000001";
const DOCUMENT = "izmisljeni-rad-0001";
const NAME = "Prije preslagivanja Analize";
const KEY = "0f0f0f0f-0000-4000-8000-0000000000ab";
const coded = (code: string) => Object.assign(new Error("izmišljeno"), { code });

function fake(answer: unknown[] | Error) {
  const seen: { token: unknown; sql: string; values: readonly unknown[] }[] = [];
  const transactions: ("commit" | "rollback")[] = [];
  const withActor: WithActor = async (token, fn) => {
    try {
      const result = await fn({
        async query(sql: string, values: readonly unknown[] = []) {
          seen.push({ token, sql, values });
          if (answer instanceof Error) throw answer;
          return { rows: answer };
        },
      } as unknown as ActorTransaction);
      transactions.push("commit");
      return result;
    } catch (error) {
      transactions.push("rollback");
      throw error;
    }
  };
  return { record: createRevisionPoint(withActor), seen, transactions };
}

describe("createRevisionPoint", () => {
  it("calls app.record_revision_point once with the work and the name, never a revision", async () => {
    const { record, seen } = fake([{ outcome: "saved", revision: "3" }]);
    expect(await record(TOKEN, DOCUMENT, NAME)).toEqual({
      status: "ok",
      outcome: "saved",
      revision: 3,
    });
    expect(seen).toEqual([
      {
        token: TOKEN,
        sql: "SELECT outcome, revision::text AS revision FROM app.record_revision_point($1, $2)",
        values: [DOCUMENT, NAME],
      },
    ]);
  });

  it.each(["saved", "already_saved"])(
    "commits %s only at the expected revision",
    async (outcome) => {
      const { record, seen, transactions } = fake([{ outcome, revision: "3" }]);
      expect(await record(TOKEN, DOCUMENT, NAME, undefined, 3)).toEqual({
        status: "ok",
        outcome,
        revision: 3,
      });
      expect(seen.map(({ values }) => values)).toEqual([[DOCUMENT, NAME]]);
      expect(transactions).toEqual(["commit"]);
    },
  );

  it.each([
    { outcome: "saved", revision: "4" },
    { outcome: "already_saved", revision: "2" },
    { outcome: "no_saved_revision", revision: null },
  ])("rolls back $outcome if revision 3 is not current", async (row) => {
    const { record, transactions } = fake([row]);
    expect(await record(TOKEN, DOCUMENT, NAME, undefined, 3)).toEqual({ status: "invalid" });
    expect(transactions).toEqual(["rollback"]);
  });

  it.each([0, -1, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1])(
    "refuses expected revision %s before the database",
    async (revision) => {
      const { record, transactions } = fake([]);
      expect(await record(TOKEN, DOCUMENT, NAME, undefined, revision)).toEqual({
        status: "invalid",
      });
      expect(transactions).toEqual([]);
    },
  );

  it("refuses a request key with an expected revision before the database", async () => {
    const { record, transactions } = fake([]);
    expect(await record(TOKEN, DOCUMENT, NAME, KEY, 3)).toEqual({ status: "invalid" });
    expect(transactions).toEqual([]);
  });

  it("preserves access refusals with a precondition", async () => {
    const missing = fake([{ outcome: "not_found", revision: null }]);
    expect(await missing.record(TOKEN, DOCUMENT, NAME, undefined, 3)).toEqual({
      status: "not_found",
    });
    expect(await fake(coded("ZD401")).record(TOKEN, DOCUMENT, NAME, undefined, 3)).toEqual({
      status: "unauthenticated",
    });
  });

  it("ARH-S9b: with a request key asks the function with the key", async () => {
    const { record, seen } = fake([{ outcome: "saved", revision: "3" }]);
    expect(await record(TOKEN, DOCUMENT, NAME, KEY)).toMatchObject({ outcome: "saved" });
    expect(seen).toEqual([
      {
        token: TOKEN,
        sql: "SELECT outcome, revision::text AS revision FROM app.record_revision_point_with_key($1, $2::uuid, $3)",
        values: [DOCUMENT, KEY, NAME],
      },
    ]);
  });

  it("answers already_saved with the revision it names", async () => {
    expect(
      await fake([{ outcome: "already_saved", revision: "9007199254740991" }]).record(
        TOKEN,
        DOCUMENT,
        NAME,
      ),
    ).toEqual({ status: "ok", outcome: "already_saved", revision: Number.MAX_SAFE_INTEGER });
  });

  it("answers no_saved_revision without a revision", async () => {
    expect(
      await fake([{ outcome: "no_saved_revision", revision: null }]).record(TOKEN, DOCUMENT, NAME),
    ).toEqual({ status: "ok", outcome: "no_saved_revision" });
  });

  it("answers not_found for the one not_found row", async () => {
    expect(
      await fake([{ outcome: "not_found", revision: null }]).record(TOKEN, DOCUMENT, NAME),
    ).toEqual({
      status: "not_found",
    });
  });

  it.each([
    ["no session", "ZD401", "unauthenticated"],
    ["a malformed name", "ZD422", "invalid"],
    ["a request key with another name", "ZD409", "invalid"],
  ])("maps %s to %s", async (_name, code, status) => {
    expect(await fake(coded(code)).record(TOKEN, DOCUMENT, NAME)).toEqual({ status });
  });

  it.each([
    ["any other code", coded("XX000")],
    ["an error without a code", new Error("izmišljeno")],
  ])("answers unavailable for %s", async (_name, error) => {
    expect(await fake(error).record(TOKEN, DOCUMENT, NAME)).toEqual({ status: "unavailable" });
  });

  it.each([
    ["no row", []],
    [
      "two rows",
      [
        { outcome: "saved", revision: "3" },
        { outcome: "saved", revision: "4" },
      ],
    ],
    ["an unknown outcome", [{ outcome: "recorded", revision: "3" }]],
    ["saved without a revision", [{ outcome: "saved", revision: null }]],
    ["revision 0", [{ outcome: "saved", revision: "0" }]],
    ["a revision that is a number", [{ outcome: "saved", revision: 3 }]],
    ["a revision past the safe integers", [{ outcome: "saved", revision: "9007199254740993" }]],
    ["no_saved_revision with a revision", [{ outcome: "no_saved_revision", revision: "3" }]],
    ["not_found with a revision", [{ outcome: "not_found", revision: "3" }]],
  ])("answers unavailable for %s", async (_name, rows) => {
    const { record, transactions } = fake(rows);
    expect(await record(TOKEN, DOCUMENT, NAME)).toEqual({ status: "unavailable" });
    expect(await record(TOKEN, DOCUMENT, NAME, undefined, 3)).toEqual({ status: "unavailable" });
    expect(transactions).toEqual(["rollback", "rollback"]);
  });

  it.each([
    ["empty", ""],
    ["a space at the start", " Uvod"],
    ["a space at the end", "Uvod "],
    ["a tab inside", "Uvod\tdrugi"],
    ["a new line inside", "Uvod\nnovi"],
    ["a C1 control", "Uvod\u0085"],
    ["a lone surrogate", "Uvod\uD800"],
    ["81 code points", "a".repeat(81)],
    ["a no-break space at the start", "\u00a0Uvod"],
    ["an em space at the end", "Uvod\u2003"],
    ["an ideographic space at the start", "\u3000Uvod"],
    ["a BOM at the end", "Uvod\ufeff"],
    ["a bidi override inside", "Uvod \u202eanaliza"],
    ["a bidi embedding inside", "Uvod \u202aanaliza"],
    ["a bidi isolate inside", "Uvod \u2066analiza\u2069"],
    ["a decomposed letter (not NFC)", "Pocetak e\u0301"],
  ])("refuses a name with %s before the database", async (_name, name) => {
    const { record, seen } = fake([{ outcome: "saved", revision: "3" }]);
    expect(await record(TOKEN, DOCUMENT, name)).toEqual({ status: "invalid" });
    expect(seen).toEqual([]);
  });
});

describe("isPointName", () => {
  it("counts code points, not UTF-16 units", () => {
    expect(isPointName("😀".repeat(80))).toBe(true);
    expect(isPointName("😀".repeat(81))).toBe(false);
    expect(isPointName("Č".repeat(80))).toBe(true);
  });

  it("has the bound of the table's check", () => {
    expect(POINT_NAME_LIMIT).toBe(80);
  });

  it("takes a Unicode space inside and a composed letter, as the table's check", () => {
    expect(isPointName("Uvod\u00a0i\u2003analiza")).toBe(true);
    expect(isPointName("Po\u010detak")).toBe(true);
    expect(isPointName("Pocetak e\u0301".normalize("NFC"))).toBe(true);
  });
});
