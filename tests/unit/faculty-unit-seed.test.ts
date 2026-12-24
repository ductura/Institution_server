// FAK-15-SRV: the units the database knows (institution.faculty_unit) are those of directory.json.
// A changed directory needs a new migration; add its rows here when it comes.
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { FACULTY_UNITS, facultyOfHomeOrg } from "../../server/domain/faculty-directory/index.ts";

const SQL = readFileSync(
  new URL("../../db/main/migrations/20261227490000_course_unit.sql", import.meta.url),
  "utf8",
);
const ROW = /^ {2}\('([^']+)', '((?:[^']|'')+)', (?:'([^']+)'|NULL), (true|false)\)[,;]$/gm;
const seeded = [...SQL.matchAll(ROW)].map(([, id, name, homeOrg, shared]) => ({
  id: id!,
  name: name!.replaceAll("''", "'"),
  homeOrg: homeOrg ?? null,
  shared: shared === "true",
}));

describe("institution.faculty_unit", () => {
  it("has every unit of the directory, with its own home organisation", () => {
    expect(
      seeded.map(({ id, name, homeOrg, shared }) => ({
        id,
        name,
        homeOrg: shared ? null : homeOrg,
      })),
    ).toEqual(FACULTY_UNITS.map(({ id, name, homeOrg }) => ({ id, name, homeOrg })));
  });

  it("puts a unit without one under its university's, and under none without a university", () => {
    const without = FACULTY_UNITS.filter((unit) => unit.homeOrg === null);
    expect(without.length).toBeGreaterThan(0);
    for (const unit of without) {
      const row = seeded.find(({ id }) => id === unit.id)!;
      const faculty = facultyOfHomeOrg(row.homeOrg);
      expect([row.id, row.shared]).toEqual([unit.id, unit.university !== null]);
      if (unit.university === null) expect(row.homeOrg).toBeNull();
      else expect(faculty).toMatchObject({ kind: "several", university: unit.university });
    }
  });
});
