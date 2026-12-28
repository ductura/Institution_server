import { expect, it } from "vitest";
import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { WithActor } from "../index.ts";
import { createWorkRetention } from "./index.ts";

const list = (name: unknown, mark: unknown) =>
  Object.fromEntries([
    ["list_name", name],
    ["list_mark", mark],
  ]);

const row = {
  outcome: "bound",
  kind: "permanent",
  ...list("Ogledni popis", null),
  years: null,
  starts: null,
};

function read(rows: readonly object[]) {
  const withActor: WithActor = async (_token, run) =>
    run({
      async query<Row>() {
        return { rows: [...rows] as Row[], rowCount: rows.length };
      },
    });
  return createWorkRetention(withRefs(withActor)).read("session", "doc-a");
}

it("returns only the list and the term for a non-year rule", async () => {
  for (const kind of ["permanent", "until_graduation", "until_academic_year_end"]) {
    expect(await read([{ ...row, kind, title: "Not returned" }])).toEqual({
      status: "ok",
      retention: { state: "bound", listName: "Ogledni popis", listMark: null, kind },
    });
  }
});

it("never guesses a rule from missing, inconsistent or duplicate fields", async () => {
  for (const bad of [
    { outcome: "not_submitted" },
    { outcome: "not_set" },
    { outcome: "unexpected" },
    { kind: "years", years: 5 },
    { kind: "years", years: 101, starts: "created" },
    { years: 1 },
    { starts: "closed" },
    list(null, null),
    list("Ogledni popis", 3),
    { kind: "other" },
  ]) {
    expect(await read([{ ...row, ...bad }])).toEqual({ status: "unavailable" });
  }
  expect(await read([row, row])).toEqual({ status: "unavailable" });
  expect(await read([])).toEqual({ status: "not_found" });
});
