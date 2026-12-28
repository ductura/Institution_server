// FAK-3-SRV (attack plan Ductus#2098) on the real database: the rules a student's editor and text
// checks take are those of the faculty that runs the course, without any setting; an essay has none
// until the student takes the offered ones; the student's choice goes first. The served profile is a
// real one of the catalogue; people and the course are those of the shared pgTAP fixture.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import {
  createWorkRules,
  readFacultyFormat,
  readTextCheckConfig,
  type WithActor,
} from "../../database/index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ANA = "D".repeat(43); // student of fak-a
const SEMINAR = "effectus-seminarski";

it("gives a work the rules of the faculty of its course, and those the student takes", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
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
    const work = await withActor(ANA, async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        "SELECT assignment_id AS id FROM app.student_workspace()",
      );
      return rows[0]!.id;
    });
    /** The profile of the editor's rules and that of the text checks. */
    const followed = async () => [
      (await readFacultyFormat(withActor, ANA, work))?.profileId ?? null,
      (await readTextCheckConfig(withActor, ANA, work))?.lektaProfileId ?? null,
    ];
    const setUp = (unit: string | null, workType: string) =>
      db.exec(`
        ALTER TABLE institution.course DISABLE TRIGGER USER;
        ALTER TABLE institution.assignment_version DISABLE TRIGGER USER;
        UPDATE institution.course SET unit_id = ${unit === null ? "NULL" : `'${unit}'`};
        UPDATE institution.assignment_version SET work_type = '${workType}';
        ALTER TABLE institution.course ENABLE TRIGGER USER;
        ALTER TABLE institution.assignment_version ENABLE TRIGGER USER;`);
    const choose = (mode: "unit" | "other" | "free", profileId?: string) =>
      createWorkRules(withActor).save(ANA, work, { mode, profileId: profileId ?? null });

    /** What student.work-rules.get says of them (part 3): the source or the reason, and the offer. */
    const told = async () => {
      const read = await createWorkRules(withActor).read(ANA, work);
      if (read.status !== "read") throw new Error(read.status);
      const { source, reason, offered } = read.inForce;
      return [reason ?? source, offered, read.mayChoose, read.submitted];
    };

    await setUp(null, "seminar_paper");
    expect(await told()).toEqual(["no_unit", [], true, null]);
    expect(await followed()).toEqual([null, null]);
    await setUp("effectus", "seminar_paper");
    expect(await followed()).toEqual([SEMINAR, SEMINAR]);
    expect(await told()).toEqual(["faculty", [SEMINAR], true, null]);
    await setUp("effectus", "essay");
    expect(await followed()).toEqual([null, null]);
    expect(await told()).toEqual(["offered", [SEMINAR], true, null]);
    expect((await choose("other", SEMINAR)).status).toBe("saved");
    expect(await followed()).toEqual([SEMINAR, SEMINAR]);
    await setUp("effectus", "seminar_paper");
    expect((await choose("other", "agr-diplomski")).status).toBe("saved");
    expect(await followed()).toEqual(["agr-diplomski", "agr-diplomski"]);
    expect(await told()).toEqual(["student", [SEMINAR], true, null]);
    expect((await choose("free")).status).toBe("saved");
    expect(await told()).toEqual(["free", [SEMINAR], true, null]);
    expect(await followed()).toEqual([null, null]);
    expect((await choose("unit")).status).toBe("saved");
    expect(await followed()).toEqual([SEMINAR, SEMINAR]);
  } finally {
    await db.close();
  }
});
