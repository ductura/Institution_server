// SRV-LEKTA-VEZA: the bundled catalogue is the package files in
// server/domain/lekta/paketi/, each loaded as written; the lint exception for
// its JSON imports names the same files; a package outside the profile list or
// an invalid one is left out whole and never stops the server.
import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { JSON_IMPORTS } from "../../../scripts/lint-rules/index.ts";
import {
  buildLektaCatalog,
  LEKTA_CATALOG,
  LEKTA_CATALOG_SKIPPED,
  LEKTA_PACKAGE_DATA,
  LEKTA_PROFILE_IDS,
  lektaPackageOf,
} from "../../../server/domain/index.ts";

const DIR = new URL("../../../server/domain/lekta/paketi/", import.meta.url);
const PROFILES = readdirSync(DIR)
  .filter((name) => name.endsWith(".json"))
  .map((name) => name.slice(0, -".json".length))
  .sort();
const KNOWN = PROFILES.filter((id) => LEKTA_PROFILE_IDS.includes(id));
const UNKNOWN = PROFILES.filter((id) => !LEKTA_PROFILE_IDS.includes(id));
// Rules of one course of the Faculty of Law. Lekta's index has no profile with these ids, so its
// own check could not run on them, and an institution cannot choose one as its faculty's rules.
const COURSE_PACKAGES = ["radno-socijalno-pravo", "sociologija", "trgovacko-pravo"];

describe("Lekta package catalogue", () => {
  it("bundles every package file in paketi/ (add its import and JSON_IMPORTS entry)", () => {
    expect(PROFILES.length).toBeGreaterThan(0);
    expect(Object.keys(LEKTA_PACKAGE_DATA).sort()).toEqual(PROFILES);
  });

  it("lets the catalogue import exactly these files (JSON_IMPORTS)", () => {
    const listed = JSON_IMPORTS["server/domain/lekta/catalog.ts"];
    expect(Array.isArray(listed) ? [...(listed as string[])].sort() : listed).toEqual(
      PROFILES.map((profile) => `./paketi/${profile}.json`).sort(),
    );
  });

  it("loads each file as written under its own profile id, and no package is invalid", () => {
    expect(LEKTA_CATALOG_SKIPPED.filter((s) => s.reason === "invalid_package")).toEqual([]);
    expect(Object.keys(LEKTA_CATALOG).sort()).toEqual(KNOWN);
    for (const profile of PROFILES) {
      const raw: unknown = JSON.parse(readFileSync(new URL(`${profile}.json`, DIR), "utf8"));
      expect(LEKTA_PACKAGE_DATA[profile]).toEqual(raw);
    }
    for (const profile of KNOWN) expect(lektaPackageOf(profile)?.profil).toBe(profile);
  });

  it("serves every faculty's package: only the course packages are left out", () => {
    const unknown = LEKTA_CATALOG_SKIPPED.filter((s) => s.reason === "unknown_profile");
    expect(unknown.map((s) => s.profileId).sort()).toEqual(UNKNOWN);
    expect(UNKNOWN).toEqual([...COURSE_PACKAGES]);
    for (const profile of UNKNOWN) expect(lektaPackageOf(profile)).toBeNull();
  });

  it("has no package without a profile, for an invented profile or for an inherited key", () => {
    expect(lektaPackageOf(null)).toBeNull();
    expect(lektaPackageOf("izmisljeni-profil-bez-paketa")).toBeNull();
    expect(lektaPackageOf("constructor")).toBeNull();
    expect(lektaPackageOf("__proto__")).toBeNull();
  });
});

describe("buildLektaCatalog", () => {
  const valid = LEKTA_PACKAGE_DATA[KNOWN[0] ?? ""];
  const id = KNOWN[0] ?? "";

  it("keeps a valid package and skips an invalid one and an unknown profile, without throwing", () => {
    const invalid = { ...(valid as object), packageVersion: "nije-verzija" };
    const other = KNOWN[1] ?? "";
    const { catalog, skipped } = buildLektaCatalog(
      {
        [id]: valid,
        [other]: invalid,
        "izmisljeni-profil": { ...(valid as object), profil: "izmisljeni-profil" },
      },
      [id, other],
    );
    expect(Object.keys(catalog)).toEqual([id]);
    expect(skipped).toEqual([
      { profileId: other, reason: "invalid_package" },
      { profileId: "izmisljeni-profil", reason: "unknown_profile" },
    ]);
  });

  it("skips a package filed under another profile than its own", () => {
    const other = KNOWN[1] ?? "";
    const { catalog, skipped } = buildLektaCatalog({ [other]: valid }, [id, other]);
    expect(catalog).toEqual({});
    expect(skipped).toEqual([{ profileId: other, reason: "invalid_package" }]);
  });
});
