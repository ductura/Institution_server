// SRV-PRAVILA-FAKULTETA: the unit of GET /api/v1/me from the institution's stored Lekta
// profile. The stored profiles are real ids of the catalogue only because only those pass it;
// the institution names are invented.
import { describe, expect, it } from "vitest";

import type { LektaPackage } from "../domain/index.ts";

import { unitOf } from "./my-account.ts";

describe("unitOf", () => {
  it("is the faculty of the bundled package of the stored profile, with the institution's name", () => {
    expect(unitOf("efzg-zavrsni", "Izmišljeni fakultet")).toEqual({
      slug: "efzg",
      displayName: "Izmišljeni fakultet",
    });
    expect(unitOf("efzg-zavrsni", null)).toEqual({ slug: "efzg", displayName: null });
  });

  it.each([
    ["no stored profile", null],
    ["a profile outside the catalogue", "izmisljeni-fakultet-zavrsni"],
    ["a stored value that is no text", 42],
    ["a stored object", { profile: "efzg-zavrsni" }],
  ])("is null for %s", (_name, stored) => {
    expect(unitOf(stored, "Izmišljeni fakultet")).toBeNull();
  });

  it("is null when the catalogue has no package for the profile", () => {
    expect(unitOf("efzg-zavrsni", "Izmišljeni fakultet", () => null)).toBeNull();
  });

  it("takes the faculty from the package, never from the profile id", () => {
    const invented = { fakultet: "izmisljeni" } as LektaPackage;
    expect(unitOf("efzg-zavrsni", null, () => invented)).toEqual({
      slug: "izmisljeni",
      displayName: null,
    });
  });
});
