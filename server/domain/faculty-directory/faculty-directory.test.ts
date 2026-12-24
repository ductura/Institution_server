import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { UNIT_ROWS, UNIVERSITIES } from "./directory.ts";
import {
  FACULTY_UNITS,
  facultyOfHomeOrg,
  facultyUnit,
  UNITS_WITHOUT_HOME_ORG,
  type HomeOrgFaculty,
} from "./index.ts";

const ids = (found: HomeOrgFaculty): string[] =>
  found.kind === "one"
    ? [found.unit.id]
    : found.kind === "several"
      ? found.units.map((u) => u.id)
      : [];

// Faculty ids that some Lekta packages write differently from Lekta's own catalogue.
const PACKAGE_FACULTY: Readonly<Record<string, readonly string[]>> = {
  "agr-doktorski": ["agr"],
  "agr-zavrsni": ["agr"],
  "unizg-agr": ["agr"],
  "math-uniri": ["matematika"],
  unisb: ["btho", "odhz", "sfsb", "teho"],
};

describe("the faculty directory", () => {
  it("has every faculty with a Lekta rule package", () => {
    const dir = new URL("../lekta/paketi/", import.meta.url);
    const faculties = new Set(
      readdirSync(dir)
        .filter((f) => f.endsWith(".json"))
        .map(
          (f) =>
            (JSON.parse(readFileSync(new URL(f, dir), "utf8")) as { fakultet: string }).fakultet,
        ),
    );
    expect(faculties.size).toBeGreaterThan(100);
    const missing = [...faculties]
      .flatMap((f) => PACKAGE_FACULTY[f] ?? [f])
      .filter((id) => facultyUnit(id) === null);
    expect(missing).toEqual([]);
  });

  it("leads to every unit from exactly one domain, except the ones listed without one", () => {
    const domains = [
      ...Object.keys(UNIVERSITIES),
      ...UNIT_ROWS.flatMap((row) => (row.homeOrg === null ? [] : [row.homeOrg])),
    ];
    expect(new Set(domains).size).toBe(domains.length);
    const reached = domains.flatMap((d) => ids(facultyOfHomeOrg(d)));
    expect(new Set(reached).size).toBe(reached.length);
    expect([...reached, ...UNITS_WITHOUT_HOME_ORG].sort()).toEqual(
      FACULTY_UNITS.map((u) => u.id).sort(),
    );
    expect(UNITS_WITHOUT_HOME_ORG).toEqual(["zvu"]);
  });

  it("writes domains the database accepts as a home organisation", () => {
    for (const unit of FACULTY_UNITS)
      if (unit.homeOrg !== null) expect(unit.homeOrg).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*\.hr$/);
    for (const { university } of UNIT_ROWS)
      if (university !== null) expect(Object.hasOwn(UNIVERSITIES, university)).toBe(true);
  });

  it("knows one faculty by its own domain, also where the domain is not its short name", () => {
    expect(ids(facultyOfHomeOrg("fsb.hr"))).toEqual(["fsb"]);
    expect(ids(facultyOfHomeOrg("FSB.hr"))).toEqual(["fsb"]);
    expect(ids(facultyOfHomeOrg("etfos.hr"))).toEqual(["ferit"]);
    expect(ids(facultyOfHomeOrg("pharma.hr"))).toEqual(["fbf"]);
  });

  it("names all faculties of a shared domain and picks none", () => {
    const rijeka = facultyOfHomeOrg("uniri.hr");
    expect(rijeka).toMatchObject({ kind: "several", university: "Sveučilište u Rijeci" });
    expect(ids(rijeka)).toHaveLength(17);
    expect(ids(rijeka)).toContain("riteh");
    // A faculty with a domain of its own is not among those of its university's domain.
    expect(ids(facultyOfHomeOrg("unist.hr"))).not.toContain("fesb");
  });

  it("does not guess: no part, neighbour or inherited key of a domain is a match", () => {
    for (const other of ["fsb", "fsb.hr.", " fsb.hr", "student.fsb.hr", "xfsb.hr", "fsb.com"])
      expect(facultyOfHomeOrg(other), other).toEqual({ kind: "unknown" });
    for (const other of ["", "constructor", "__proto__", "srce.hr"])
      expect(facultyOfHomeOrg(other), other).toEqual({ kind: "unknown" });
    expect(facultyOfHomeOrg(null)).toEqual({ kind: "unknown" });
    expect(facultyUnit("constructor")).toBeNull();
  });

  it("tells faculties of the same field in two cities apart by name", () => {
    const names = FACULTY_UNITS.map((u) => u.name);
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
    expect(facultyUnit("efzg")?.university).toBe("Sveučilište u Zagrebu");
    expect(facultyUnit("efst")).toMatchObject({
      name: "Ekonomski fakultet u Splitu",
      university: "Sveučilište u Splitu",
    });
  });
});
