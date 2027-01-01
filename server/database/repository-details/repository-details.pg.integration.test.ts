// ED-NOV-02-SRV: over the real database, the student of a thesis keeps the details for the
// repository and reads what the rules of the work ask for. Who else may not is in pgTAP
// (db/main/tests/569-repository-details.sql). Invented people and works only.
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../index.ts";

import { createRepositoryDetailsStore } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);

let db: TestDatabase;
beforeEach(async () => {
  db = await createTestDatabase("main", { authority: true });
  for (const file of ["institution", "mentorship", "work-reach", "citation-style"])
    await db.exec(readFileSync(new URL(`${file}.inc`, FIXTURES), "utf8"));
  await db.exec("SELECT pg_temp.add_work('ana', 'fak_a', 'zm1'); SELECT pg_temp.tick();");
});
afterEach(async () => {
  await db.close();
});

const withActor: WithActor = async (token, run) => {
  await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
  await db.exec("SET LOCAL ROLE ductus_app");
  try {
    return await run({
      async query<Row>(sql: string, args?: readonly unknown[]) {
        const { rows } = await db.query<Row>(sql, [...(args ?? [])]);
        return { rows, rowCount: rows.length };
      },
    });
  } finally {
    await db.exec("RESET ROLE");
  }
};
const store = createRepositoryDetailsStore(withActor);
const one = async (sql: string, args: unknown[]) =>
  (await db.query<{ value: string }>(sql, args)).rows[0]!.value;
const tokenOf = (name: string) => one("SELECT token AS value FROM tok WHERE name = $1", [name]);
const valueOf = (name: string) => one("SELECT val AS value FROM ref WHERE name = $1", [name]);

const DETAILS = {
  language: "hr",
  titles: [{ language: "hr", text: "Pamćenje pri učenju" }],
  abstracts: [{ language: "hr", text: "Prvi odlomak.\nDrugi odlomak." }],
  keywords: [{ language: "hr", words: ["pamćenje"] }],
  funding: null,
  statement: null,
  access: { kind: "open", licence: "cc-by" },
};

it("keeps the record by version, and a letter in two parts as one", async () => {
  const [token, work] = [await tokenOf("ana"), await valueOf("doc_ana")];
  expect(await store.read(token, work)).toMatchObject({ version: 0, details: { titles: [] } });
  const sent = {
    ...DETAILS,
    titles: [{ language: "hr", text: "Pamćenje pri učenju".normalize("NFD") }],
  };
  const saved = await store.save(token, work, 0, sent);
  expect(saved).toEqual({ version: 1, details: DETAILS, required: [] });
  expect(await store.read(token, work)).toEqual(saved);
});

it("names what the rules the student chose for the work ask for", async () => {
  const [token, work] = [await tokenOf("ana"), await valueOf("doc_ana")];
  await withActor(token, async (tx) =>
    tx.query("SELECT mode FROM institution.save_work_rules_choice($1, 'other', 'fdmz-diplomski')", [
      await valueOf("zm1"),
    ]),
  );
  const { required } = await store.read(token, work);
  expect(required.map(({ field, languages, max, unit }) => [field, languages, max, unit])).toEqual([
    ["abstracts", ["hr"], 250, "words"],
    ["abstracts", ["en"], 350, "words"],
    ["keywords", ["hr", "en"], 7, "items"],
  ]);
});
