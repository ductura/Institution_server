// SRV-PRAVILA-FAKULTETA: the unit of GET /api/v1/me from the institution's stored Lekta
// profile. The stored profiles are real ids of the catalogue only because only those pass it;
// the institution names are invented.
import { describe, expect, it } from "vitest";

import type { LektaPackage } from "../domain/index.ts";

import { createMyAccountReader, unitOf } from "./my-account.ts";
import type { WithActor } from "./with-actor.ts";

describe("unitOf", () => {
  it("is the faculty of the bundled package of the stored profile, with the institution's name", () => {
    expect(unitOf("efzg-zavrsni", null, "Izmišljeni fakultet")).toEqual({
      slug: "efzg",
      displayName: "Izmišljeni fakultet",
    });
    expect(unitOf("efzg-zavrsni", null, null)).toEqual({
      slug: "efzg",
      displayName: "Ekonomski fakultet",
    });
  });

  // FAK-5-SRV
  it("is the faculty of the home organisation when no profile is set", () => {
    expect(unitOf(null, "fsb.hr", "Ustanova A (test)")).toEqual({
      slug: "fsb",
      displayName: "Ustanova A (test)",
    });
    expect(unitOf(null, "fsb.hr", null)).toEqual({
      slug: "fsb",
      displayName: "Fakultet strojarstva i brodogradnje",
    });
  });

  it("lets the profile the administrator set win over the home organisation", () => {
    expect(unitOf("efzg-zavrsni", "fsb.hr", null)?.slug).toBe("efzg");
  });

  it.each([
    ["a home organisation several faculties share", "uniri.hr"],
    ["a home organisation outside the directory", "fakultet-a.test"],
  ])("picks no faculty for %s", (_name, homeOrg) => {
    expect(unitOf(null, homeOrg, "Ustanova A (test)")).toBeNull();
  });

  it.each([
    ["no stored profile", null],
    ["a profile outside the catalogue", "izmisljeni-fakultet-zavrsni"],
    ["a stored value that is no text", 42],
    ["a stored object", { profile: "efzg-zavrsni" }],
  ])("is null for %s", (_name, stored) => {
    expect(unitOf(stored, null, "Izmišljeni fakultet")).toBeNull();
  });

  it("is null when the catalogue has no package for the profile, whatever the home organisation", () => {
    expect(unitOf("efzg-zavrsni", null, "Izmišljeni fakultet", () => null)).toBeNull();
    expect(unitOf("efzg-zavrsni", "fsb.hr", "Izmišljeni fakultet", () => null)).toBeNull();
    expect(unitOf("izmisljeni-fakultet-zavrsni", "fsb.hr", null)).toBeNull();
  });

  it("takes the faculty from the package, never from the profile id", () => {
    const invented = { fakultet: "izmisljeni" } as LektaPackage;
    expect(unitOf("efzg-zavrsni", null, null, () => invented)).toEqual({
      slug: "izmisljeni",
      displayName: null,
    });
  });
});

// ARH-B1b (owner's decision O5): a person with no role reads an empty list.
describe("createMyAccountReader", () => {
  const row = (roles: unknown) => ({
    institution_slug: "fakultet-a",
    institutionDisplayName: "Fakultet A (test)",
    displayName: "Ana Primjer",
    roles,
    lektaProfile: null,
    homeOrg: null,
    userId: "00000000-0000-4000-8000-000000000001",
    institutionId: "00000000-0000-4000-8000-000000000002",
  });
  const readerOf = (rows: unknown[]) =>
    createMyAccountReader((async (_token, fn) =>
      fn({ query: async () => ({ rows }) } as never)) as WithActor);

  it("accepts an empty role list", async () => {
    const result = await readerOf([row([])])("token");
    expect(result.ok && result.value.roles).toEqual([]);
  });

  it("keeps the roles of a student", async () => {
    const result = await readerOf([row(["student"])])("token");
    expect(result.ok && result.value.roles).toEqual(["student"]);
  });

  it("gives the faculty of the home organisation to a person with no role", async () => {
    const result = await readerOf([{ ...row([]), homeOrg: "fsb.hr" }])("token");
    expect(result.ok && result.value.unit).toEqual({
      slug: "fsb",
      displayName: "Fakultet A (test)",
    });
  });

  it("still refuses a role outside its words", async () => {
    await expect(readerOf([row(["operator"])])("token")).rejects.toThrow("malformed row");
  });

  it("still refuses roles that are not a list", async () => {
    await expect(readerOf([row(null)])("token")).rejects.toThrow("malformed row");
  });
});
