// ED-NOV-21-SRV: the facts of the file name over the real database: the student
// owner of the work reads them; the teacher of the assignment, another student,
// an unknown work and no session do not. Invented people only (the shared
// fixture of db/main/tests).
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../index.ts";
import { shownWorkIds } from "../work-ref/index.ts";
import { createWorkFileNameReader } from "./name.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);

it("reads author, year and kind for the student of the work alone", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    await db.exec(
      readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
        /^\\ir institution\.inc\r?\n/mu,
        "",
      ),
    );
    await db.exec(`INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
      SELECT id, institution_id, 'Ana', 'Anić' FROM person WHERE name = 'ana'`);
    const tokenOf = async (name: string) =>
      (await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [name])).rows[0]!
        .token;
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
    const read = createWorkFileNameReader(withActor);

    expect(await read(await tokenOf("ana"), "doc-a")).toEqual({
      author: "Ana Anić",
      year: 2027,
      workType: "essay",
    });
    expect(await read(await tokenOf("vesna"), "doc-a")).toBeNull();
    expect(await read(await tokenOf("dora"), "doc-a")).toBeNull();
    expect(await read(await tokenOf("ana"), "doc-unknown")).toBeNull();

    const teacher = await tokenOf("vesna");
    const assignment = (await db.query<{ id: string }>("SELECT pg_temp.id('z1') AS id")).rows[0]!
      .id;
    await withActor(teacher, (tx) =>
      tx.query("SELECT collaboration.set_anonymous_grading($1::uuid, true)", [assignment]),
    );
    const label = (await withActor(teacher, (tx) => shownWorkIds(tx, ["doc-a"]))).get("doc-a");
    expect(label).toBeDefined();
    expect(label).not.toBe("doc-a");
    expect(await read(teacher, label!)).toBeNull();
  } finally {
    await db.close();
  }
});
