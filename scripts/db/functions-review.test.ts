// ARH-S7: the review of functions after a merge must show a change that a later
// migration undoes. The databases are in tests/db/functions-review.integration.test.ts.
import assert from "node:assert/strict";

import { test } from "vitest";

import {
  compareMigrations,
  type FunctionState,
  historyOf,
  renderReview,
  requireLocalServer,
  returnedBefore,
  undoneLines,
} from "./index.ts";

const PROBE = "app.probe()";
const FIRST = "20260102000000_first.sql";
const SECOND = "20260103000000_second.sql";
const OLD = "SELECT 1\nFROM a";
const GUARDED = "SELECT 1\nFROM a\nWHERE guard()";
const state = (migration: string, functions: Record<string, string>): FunctionState => ({
  migration,
  functions: new Map(Object.entries(functions)),
});
const files = (texts: Record<string, string>): Map<string, Buffer> =>
  new Map(Object.entries(texts).map(([name, text]) => [name, Buffer.from(text)]));
const review = (
  states: FunctionState[],
  checkout: Record<string, string> = {},
  baseMigrations: Record<string, string> = {},
  stale: string[] = [],
): { report: string; summary: string } =>
  renderReview({
    base: "base",
    baseMigrations: files(baseMigrations),
    checkout: files(checkout),
    states,
    stale,
    diff: (before, after) => `${before} => ${after}`,
  });

test("the history holds only the migrations that changed the function", () => {
  const states = [
    state("base", { [PROBE]: OLD }),
    state(FIRST, { [PROBE]: GUARDED }),
    state("20260102500000_other.sql", { [PROBE]: GUARDED, "app.other()": "x" }),
    state(SECOND, {}),
  ];
  assert.deepEqual(historyOf(PROBE, states), [
    { migration: FIRST, before: OLD, after: GUARDED },
    { migration: SECOND, before: GUARDED, after: "" },
  ]);
  assert.deepEqual(historyOf("app.none()", states), []);
});

test("a line that a later migration drops or brings back is undone, and an indent is not", () => {
  const lost = historyOf(PROBE, [
    state("base", { [PROBE]: "keep\nleak" }),
    state(FIRST, { [PROBE]: "keep\nguard" }),
    state(SECOND, { [PROBE]: "  keep\nleak\nmore" }),
  ]);
  assert.deepEqual(undoneLines(lost), [
    `${FIRST} added, gone at the end: guard`,
    `${FIRST} removed, back at the end: leak`,
  ]);
  const kept = historyOf(PROBE, [
    state("base", { [PROBE]: "keep\nleak" }),
    state(FIRST, { [PROBE]: "keep\nguard" }),
    state(SECOND, { [PROBE]: "  keep\n  guard\nmore" }),
  ]);
  assert.deepEqual(undoneLines(kept), []);
});

test("one of two equal lines lost is undone too", () => {
  const history = historyOf(PROBE, [
    state("base", { [PROBE]: "guard" }),
    state(FIRST, { [PROBE]: "guard\nx\nguard" }),
    state(SECOND, { [PROBE]: "guard\nx" }),
  ]);
  assert.deepEqual(undoneLines(history), [`${FIRST} added, gone at the end: guard`]);
});

test("an old body that is put back is named although nothing differs at the end", () => {
  const states = [
    state("base", { [PROBE]: OLD }),
    state(FIRST, { [PROBE]: GUARDED }),
    state(SECOND, { [PROBE]: OLD }),
  ];
  assert.equal(returnedBefore(historyOf(PROBE, states)), FIRST);
  const { report, summary } = review(states);
  assert.equal(
    summary,
    "0 changed, 0 removed, 0 new; 1 written by more than one new migration, 1 of them with undone lines",
  );
  assert.ok(report.includes(`THE WHOLE FUNCTION IS BACK to what it was before ${FIRST}`));
  assert.ok(report.includes(`${FIRST} added, gone at the end: WHERE guard()`));
});

test("a function that is new and then replaced did not come back", () => {
  const states = [
    state("base", {}),
    state(FIRST, { [PROBE]: OLD }),
    state(SECOND, { [PROBE]: GUARDED }),
  ];
  assert.equal(returnedBefore(historyOf(PROBE, states)), undefined);
});

test("the report shows changed, removed and new functions with their migration", () => {
  const { report, summary } = review([
    state("base", { [PROBE]: OLD, "app.gone()": "gone body" }),
    state(FIRST, { [PROBE]: GUARDED, "app.new()": "new body" }),
  ]);
  assert.ok(summary.startsWith("1 changed, 1 removed, 1 new; 0 written"));
  const [, changed = "", removed = "", added = ""] = report.split(/\n## (?:changed|removed|new) /);
  assert.ok(changed.includes(`### \`${PROBE}\`\n\nBy ${FIRST}.`));
  assert.ok(changed.includes(`${OLD} => ${GUARDED}`));
  assert.ok(removed.includes("### `app.gone()`") && removed.includes("gone body"));
  assert.ok(added.includes("### `app.new()`") && added.includes("new body"));
});

test("a function changed by a migration that does not name it is listed", () => {
  const states = [state("base", { [PROBE]: OLD }), state(FIRST, { [PROBE]: GUARDED })];
  const heading = "## Changed by a migration that does not name the function";
  const named = review(states, { [FIRST]: "CREATE OR REPLACE FUNCTION app.probe()" }).report;
  assert.ok(named.includes(`${heading} (0)`));
  const unnamed = review(states, { [FIRST]: "DO $$ BEGIN EXECUTE x; END $$" }).report;
  assert.ok(unnamed.includes(`${heading} (1)\n\n- \`${PROBE}\`: ${FIRST}`));
});

test("changed and missing migrations of the base and a stale ledger are in the report", () => {
  const base = { "1.sql": "a", "2.sql": "b", "3.sql": "c" };
  const checkout = { "5.sql": "e", "4.sql": "d", "1.sql": "a", "2.sql": "B" };
  assert.deepEqual(compareMigrations(files(base), files(checkout)), {
    edited: ["2.sql"],
    missing: ["3.sql"],
    added: ["4.sql", "5.sql"],
  });
  const { report } = review([state("base", {})], checkout, base, [PROBE]);
  assert.ok(report.includes(`does not match its own migrations for: ${PROBE}`));
  assert.ok(report.includes("that the checkout changed: 2.sql"));
  assert.ok(report.includes("that the checkout lacks: 3.sql"));
});

test("only a plain URL to this machine is accepted, and the message does not show it", () => {
  for (const host of ["127.0.0.1:54329", "localhost:5432", "[::1]:54329"]) {
    assert.equal(requireLocalServer(`postgres://u:p@${host}/ductura`).host, host);
  }
  for (const url of [
    "postgres://u:p@db.example.test:5432/ductura",
    "postgres://u:p@127.0.0.1:54329/ductura?host=db.example.test",
    "postgres://u:p@127.0.0.1:54329/ductura#x",
    "https://127.0.0.1/ductura",
    "not a url",
  ]) {
    assert.throws(
      () => requireLocalServer(url),
      (error: Error) => error.message.includes("this machine") && !error.message.includes(url),
    );
  }
});
