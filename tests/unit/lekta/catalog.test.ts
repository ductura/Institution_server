// SRV-LEKTA-VEZA: the bundled catalogue is exactly the package files in
// server/domain/lekta/paketi/, each loaded as written, and the lint exception
// for its JSON imports names the same files.
import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { JSON_IMPORTS } from "../../../scripts/lint-rules/import-boundary.ts";
import {
  LEKTA_CATALOG,
  LEKTA_PACKAGE_DATA,
  LEKTA_PROFILE_IDS,
  lektaPackageOf,
} from "../../../server/domain/index.ts";

const DIR = new URL("../../../server/domain/lekta/paketi/", import.meta.url);
const FILES = readdirSync(DIR)
  .filter((name) => name.endsWith(".json"))
  .sort();
const PROFILES = FILES.map((name) => name.slice(0, -".json".length));

describe("Lekta package catalogue", () => {
  it("bundles every package file in paketi/ and nothing else", () => {
    expect(PROFILES.length).toBeGreaterThan(0);
    expect(Object.keys(LEKTA_PACKAGE_DATA).sort()).toEqual(PROFILES);
    expect(Object.keys(LEKTA_CATALOG).sort()).toEqual(PROFILES);
  });

  it("loads each file as written, under its own profile id", () => {
    for (const profile of PROFILES) {
      const raw: unknown = JSON.parse(readFileSync(new URL(`${profile}.json`, DIR), "utf8"));
      expect(LEKTA_PACKAGE_DATA[profile]).toEqual(raw);
      expect(LEKTA_PROFILE_IDS).toContain(profile);
      expect(lektaPackageOf(profile)?.profil).toBe(profile);
    }
  });

  it("lets the catalogue import exactly these files (JSON_IMPORTS)", () => {
    expect(JSON_IMPORTS["server/domain/lekta/catalog.ts"]).toEqual(
      FILES.map((name) => `./paketi/${name}`),
    );
  });

  it("has no package without a profile, for a profile without a file, or for an inherited key", () => {
    expect(lektaPackageOf(null)).toBeNull();
    const without = LEKTA_PROFILE_IDS.find((id) => !PROFILES.includes(id));
    expect(without).toBeDefined();
    expect(lektaPackageOf(without ?? "")).toBeNull();
    expect(lektaPackageOf("constructor")).toBeNull();
    expect(lektaPackageOf("__proto__")).toBeNull();
  });
});
