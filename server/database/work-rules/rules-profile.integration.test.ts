// FAK-3-SRV, part 2a (attack plan Ductus#2098, 5.2 to 5.4): institution.rules_profile says of every
// faculty and kind of work what the domain says. A new release of Lekta that changes one of them
// needs a migration for the other.
import { afterAll, beforeAll, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import { FACULTY_WORK_TYPES, facultyProfileOf, LEKTA_CATALOG } from "../../domain/index.ts";

let db: TestDatabase;
beforeAll(async () => {
  db = await createTestDatabase("main");
}, 60_000);
afterAll(() => db.close());

type Row = {
  id: string;
  unit: string;
  workTypes: string[];
  appliedTo: string[];
  confirmed: boolean;
};

it("holds the profiles of the served catalogue, each as the domain has it", async () => {
  const { rows } = await db.query<Row>(
    `SELECT id, unit_id AS unit, work_types AS "workTypes", applied_to AS "appliedTo", confirmed
       FROM institution.rules_profile ORDER BY id`,
  );
  expect(rows.map((row) => row.id)).toEqual(Object.keys(LEKTA_CATALOG).sort());

  const units = await db.query<{ id: string }>("SELECT id FROM institution.faculty_unit");
  for (const { id: unit } of units.rows)
    for (const workType of FACULTY_WORK_TYPES) {
      const offeredOnly = workType === "essay" || workType === "short_paper";
      const kind = offeredOnly ? "seminar_paper" : workType;
      const written = rows.filter((row) => row.unit === unit && row.workTypes.includes(kind));
      const applied = offeredOnly ? [] : written.filter((row) => row.appliedTo.includes(kind));
      const [one] = applied;
      const found =
        one !== undefined
          ? { kind: "one", profileId: one.id, confirmed: one.confirmed }
          : written.length > 0
            ? { kind: "choose", profileIds: written.map((row) => row.id) }
            : { kind: "none" };
      expect(applied.length, `${unit} ${workType}`).toBeLessThanOrEqual(1);
      expect(found, `${unit} ${workType}`).toEqual(facultyProfileOf(unit, workType));
    }
});
