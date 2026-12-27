import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { FACULTY_UNITS } from "../faculty-directory/index.ts";
import { LEKTA_CATALOG } from "../lekta/index.ts";

import { FACULTY_WORK_TYPES, facultyProfileOf, type FacultyProfile } from "./index.ts";
import { REVIEWED_ROWS } from "./reviewed.ts";
import { PROFILE_ROWS } from "./rows.ts";

const rows = PROFILE_ROWS.map((row) => {
  const [id = "", unit = "", kinds = "", status = ""] = row.split(" ");
  return { row, id, unit, kinds: kinds.split(","), status };
});
const reviewed = REVIEWED_ROWS.map((row) => {
  const [id = "", basis = "", pin = ""] = row.split(" ");
  return { id, basis, pin };
});
const all = FACULTY_UNITS.flatMap(({ id: unit }) =>
  FACULTY_WORK_TYPES.map((workType) => ({
    unit,
    workType,
    found: facultyProfileOf(unit, workType),
  })),
);
const idsOf = (found: FacultyProfile): readonly string[] =>
  found.kind === "one" ? [found.profileId] : found.kind === "choose" ? found.profileIds : [];

describe("the rows from Lekta", () => {
  it("name each profile once, with a faculty of the directory, known kinds and status", () => {
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
    const units = new Set(FACULTY_UNITS.map((u) => u.id));
    expect(rows.filter((r) => !units.has(r.unit))).toEqual([]);
    const kinds = ["seminar", "final", "graduate", "specialist", "doctoral", "project", "article"];
    const other = rows.filter((r) => !r.kinds.every((k) => kinds.includes(k)));
    // Lekta gives this one no kind of work: its source does not say it is for the final thesis.
    expect(other.map((r) => r.row.split(" ")[2])).toEqual(["-"]);
    expect(other.map((r) => r.id)).toEqual(["pmf-geologija-zavrsni"]);
    expect(new Set(rows.map((r) => r.status))).toEqual(
      new Set(["partial", "verified", "research"]),
    );
  });

  it("have every package the server serves", () => {
    const ids = new Set(rows.map((r) => r.id));
    expect(Object.keys(LEKTA_CATALOG).filter((id) => !ids.has(id))).toEqual([]);
  });

  it("agree with the faculty of the package", () => {
    // Some packages write the faculty differently from Lekta's own catalogue.
    const written: Record<string, readonly string[]> = {
      agr: ["agr", "unizg-agr", "agr-zavrsni", "agr-doktorski"],
      matematika: ["math-uniri"],
      btho: ["unisb"],
      odhz: ["unisb"],
      sfsb: ["unisb"],
      teho: ["unisb"],
    };
    const wrong = rows.filter(({ id, unit }) => {
      const faculty = LEKTA_CATALOG[id]?.fakultet;
      return faculty !== undefined && !(written[unit] ?? [unit]).includes(faculty);
    });
    expect(wrong).toEqual([]);
  });
});

describe("the review", () => {
  // A changed pin means that the programmes, kinds, status or source documents are not the ones that
  // were read: read them again in Lekta, then write the new pin, or take the profile off the list.
  it("holds for what is served now", () => {
    const changed = reviewed.flatMap(({ id, pin }) => {
      const row = rows.find((r) => r.id === id)?.row ?? "";
      const documents = (LEKTA_CATALOG[id]?.izvori ?? [])
        .filter((s) => s.datoteka.startsWith("data/sources/"))
        .map((s) => s.sha256)
        .sort();
      const now = createHash("sha256")
        .update([row, ...documents].join("\n"))
        .digest("hex");
      return documents.length > 0 && now.startsWith(pin) && pin.length === 12
        ? []
        : [`${id} ${now.slice(0, 12)}`];
    });
    expect(changed).toEqual([]);
  });

  it("says whose document each is, once, and has no profile that is not applied", () => {
    expect(new Set(reviewed.map((r) => r.basis))).toEqual(new Set(["faculty", "university"]));
    const applied = all.flatMap(({ found }) => (found.kind === "one" ? [found.profileId] : []));
    expect(reviewed.map((r) => r.id)).toEqual([...new Set(applied)].sort());
  });
});

describe("the profile of a faculty for a kind of work", () => {
  it("is the guidelines of the whole faculty, each kind its own", () => {
    const profile = (workType: Parameters<typeof facultyProfileOf>[1]) =>
      facultyProfileOf("agr", workType);
    expect(profile("bachelor_thesis")).toMatchObject({ kind: "one", profileId: "agr-zavrsni" });
    expect(profile("master_thesis")).toMatchObject({ kind: "one", profileId: "agr-diplomski" });
    expect(profile("doctoral_thesis")).toMatchObject({ kind: "one", profileId: "agr-doktorski" });
  });

  it("only offers an essay and a short paper the guidelines for a seminar paper", () => {
    expect(facultyProfileOf("fpzg", "seminar_paper").kind).toBe("one");
    for (const workType of ["essay", "short_paper"] as const) {
      expect(facultyProfileOf("fpzg", workType)).toEqual({
        kind: "choose",
        profileIds: ["fpzg-opci-akademski-rad"],
      });
      expect(facultyProfileOf("agr", workType)).toEqual({ kind: "none" });
      for (const { id } of FACULTY_UNITS)
        expect(idsOf(facultyProfileOf(id, workType))).toEqual(
          idsOf(facultyProfileOf(id, "seminar_paper")),
        );
    }
  });

  it("says whether Lekta confirmed it", () => {
    for (const { found } of all)
      if (found.kind === "one")
        expect(found.confirmed, found.profileId).toBe(
          rows.find((r) => r.id === found.profileId)?.status === "verified",
        );
  });

  it("is not picked among the guidelines of several studies", () => {
    const found = facultyProfileOf("fpzg", "bachelor_thesis");
    expect(found.kind).toBe("choose");
    expect(idsOf(found).length).toBeGreaterThan(1);
  });

  it.each([
    ["fhs", "seminar_paper", "fhs-povijest-seminarski"],
    ["unizd", "seminar_paper", "unizd-francuski-seminarski"],
    ["pravos", "seminar_paper", "pravos-radno-pravo-seminarski"],
    // Three programmes in Lekta, yet the document is of one department.
    ["ufri", "seminar_paper", "ufri-katedra-druzstvenih-seminarski"],
    // The only one for the final thesis just because the one for geology has no kind of work.
    ["pmf", "bachelor_thesis", "pmf-biologija-zavrsni"],
    ["fsb", "bachelor_thesis", "fsb-zavrsni"],
    ["fer", "master_thesis", "fer-diplomski"],
    ["oss", "bachelor_thesis", "oss-zavrsni"],
  ] as const)("is only offered when it is for a part of the faculty: %s %s", (unit, kind, id) => {
    expect(facultyProfileOf(unit, kind)).toEqual({ kind: "choose", profileIds: [id] });
  });

  it.each([
    // The documents name one study or another level, though Lekta lists the profile for the faculty.
    ["fgag", "bachelor_thesis", "fgag-zavrsni"],
    ["fpzpu", "master_thesis", "fpzpu-diplomski"],
    ["kbfst", "master_thesis", "kbfst-diplomski"],
    // The departments have their own guidelines, which Lekta does not have yet.
    ["pmf", "doctoral_thesis", "pmf-doktorski"],
  ] as const)("is only offered when its documents are for a part: %s %s", (unit, kind, id) => {
    expect(facultyProfileOf(unit, kind)).toEqual({ kind: "choose", profileIds: [id] });
  });

  it("offers every guideline whose documents are for a part, and picks none", () => {
    expect(facultyProfileOf("efzg", "seminar_paper")).toEqual({
      kind: "choose",
      profileIds: ["efzg-integrirani-seminarski", "efzg-seminarski"],
    });
  });

  it("needs a review, a finished profile and no other one, also of those without a package", () => {
    const a = { id: "a", unit: "alfa", kinds: ["seminar"], status: "verified" };
    const b = { ...a, id: "b" };
    const found = (profiles: readonly (typeof a)[], reviewed = ["a"]) =>
      facultyProfileOf("alfa", "seminar_paper", {
        profiles,
        reviewed: new Set(reviewed),
        isServed: (id) => id === "a",
      });
    expect(found([a])).toEqual({ kind: "one", profileId: "a", confirmed: true });
    expect(found([{ ...a, status: "partial" }])).toMatchObject({ kind: "one", confirmed: false });
    const offered = { kind: "choose", profileIds: ["a"] };
    expect(found([a], [])).toEqual(offered);
    expect(found([{ ...a, status: "research" }])).toEqual(offered);
    expect(found([a, b])).toEqual(offered);
    expect(found([b])).toEqual({ kind: "none" });
  });

  it("is not picked when the other guidelines have no package", () => {
    const found = facultyProfileOf("alu", "master_thesis");
    expect(found.kind).toBe("choose");
    expect(idsOf(found)).not.toContain("alu-nastavnicki-diplomski");
  });

  it("is none without guidelines, without a package and for an unknown faculty", () => {
    expect(facultyProfileOf("agromed", "bachelor_thesis")).toEqual({ kind: "none" });
    expect(facultyProfileOf("nepoznat", "seminar_paper")).toEqual({ kind: "none" });
    expect(facultyProfileOf("", "seminar_paper")).toEqual({ kind: "none" });
  });

  it("is always served, of that faculty, and never one Lekta only researches", () => {
    for (const { unit, found } of all)
      for (const id of idsOf(found)) {
        expect(LEKTA_CATALOG[id], id).toBeDefined();
        expect(rows.find((r) => r.id === id)?.unit, id).toBe(unit);
        if (found.kind === "one")
          expect(rows.find((r) => r.id === id)?.status).not.toBe("research");
      }
  });
});
