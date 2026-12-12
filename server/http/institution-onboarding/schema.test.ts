import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";

import {
  opsInstitutionAdministratorsPost,
  opsInstitutionBrandingPut,
  opsInstitutionsPost,
} from "../../contracts/index.ts";

// The request schemas as the routes declare them.
const OpsInstitutionInput = opsInstitutionsPost.request.body;
const OpsFirstAdminInput = opsInstitutionAdministratorsPost.request.body;
const OpsInstitutionBrandingInput = opsInstitutionBrandingPut.request.body;
const InstitutionSlug = OpsInstitutionInput.properties.slug;

// NF-O-USTANOVE-SRV: what the request schemas of the onboarding routes accept
// and refuse. All values are invented.
const INSTITUTION = {
  slug: "demo-ustanova",
  displayName: "Izmišljena ustanova",
  aaiHomeOrg: "demo-ustanova.example.invalid",
  studentSeats: 0,
  teacherSeats: 10,
  networkEngineerSeats: 2,
  institutionAdminSeats: 1_000_000,
  requestRef: "URBROJ-2026-0123",
};
const ADMIN = { hrEduPersonUniqueId: "demo@demo.example.invalid", requestRef: "URBROJ-2026-0123" };
const MARK = {
  shortLabel: "DEMO",
  universityNameHr: null,
  universityNameEn: null,
  sourceUrl: null,
  permissionNote: null,
  logoMediaType: null,
  logoBase64: null,
  requestRef: "URBROJ-2026-0123",
};

describe("slug", () => {
  it.each(["ab", "demo-1", "a".repeat(32), "00"])("accepts %s", (slug) => {
    expect(Value.Check(InstitutionSlug, slug)).toBe(true);
  });
  it.each(["a", "A1", "demo_1", "a".repeat(33), "", "demo 1", "demo\n"])("refuses %j", (slug) => {
    expect(Value.Check(InstitutionSlug, slug)).toBe(false);
  });
});

describe("OpsInstitutionInput", () => {
  it("accepts a full body, seats 0 and 1000000 included", () => {
    expect(Value.Check(OpsInstitutionInput, INSTITUTION)).toBe(true);
  });
  it.each([
    ["an extra key", { ...INSTITUTION, extra: 1 }],
    ["a missing slug", { ...INSTITUTION, slug: undefined }],
    ["a missing requestRef", { ...INSTITUTION, requestRef: undefined }],
    ["a requestRef with a space at the start", { ...INSTITUTION, requestRef: " U" }],
    ["a requestRef with a space at the end", { ...INSTITUTION, requestRef: "U " }],
    ["a multi-line requestRef", { ...INSTITUTION, requestRef: "U\nV" }],
    ["a requestRef over 200 characters", { ...INSTITUTION, requestRef: "U".repeat(201) }],
    ["an aaiHomeOrg in capitals", { ...INSTITUTION, aaiHomeOrg: "Demo.example.invalid" }],
    ["an aaiHomeOrg without a dot", { ...INSTITUTION, aaiHomeOrg: "demo" }],
    ["an aaiHomeOrg with an underscore", { ...INSTITUTION, aaiHomeOrg: "de_mo.example.invalid" }],
    ["negative seats", { ...INSTITUTION, teacherSeats: -1 }],
    ["fractional seats", { ...INSTITUTION, teacherSeats: 0.5 }],
    ["seats as text", { ...INSTITUTION, teacherSeats: "1" }],
    ["seats over a million", { ...INSTITUTION, studentSeats: 1_000_001 }],
    ["an empty display name", { ...INSTITUTION, displayName: "" }],
  ])("refuses %s", (_, body) => {
    expect(Value.Check(OpsInstitutionInput, body)).toBe(false);
  });
});

describe("OpsFirstAdminInput", () => {
  it("accepts the identifier and the reference", () => {
    expect(Value.Check(OpsFirstAdminInput, ADMIN)).toBe(true);
  });
  it.each([
    ["an extra key", { ...ADMIN, userId: "x" }],
    ["an identifier with a space", { ...ADMIN, hrEduPersonUniqueId: "a b" }],
    ["an empty identifier", { ...ADMIN, hrEduPersonUniqueId: "" }],
    ["an identifier over 255 characters", { ...ADMIN, hrEduPersonUniqueId: "a".repeat(256) }],
    ["a requestRef with spaces at its ends", { ...ADMIN, requestRef: " U " }],
    ["no requestRef", { hrEduPersonUniqueId: ADMIN.hrEduPersonUniqueId }],
  ])("refuses %s", (_, body) => {
    expect(Value.Check(OpsFirstAdminInput, body)).toBe(false);
  });
});

describe("OpsInstitutionBrandingInput", () => {
  it("accepts a mark without a logo and a PNG or WebP type with bytes", () => {
    expect(Value.Check(OpsInstitutionBrandingInput, MARK)).toBe(true);
    for (const logoMediaType of ["image/png", "image/webp"]) {
      expect(
        Value.Check(OpsInstitutionBrandingInput, {
          ...MARK,
          logoMediaType,
          logoBase64: "iVBORw0K",
        }),
      ).toBe(true);
    }
  });
  it.each([
    ["an SVG type", { ...MARK, logoMediaType: "image/svg+xml", logoBase64: "PHN2Zz4=" }],
    ["a JPEG type", { ...MARK, logoMediaType: "image/jpeg", logoBase64: "iVBORw0K" }],
    ["logo bytes that are no Base64", { ...MARK, logoMediaType: "image/png", logoBase64: "<svg>" }],
    ["no requestRef", { ...MARK, requestRef: undefined }],
    ["a requestRef with a space at the end", { ...MARK, requestRef: "U " }],
    ["an extra key", { ...MARK, slug: "demo-ustanova" }],
    ["a short label over six characters", { ...MARK, shortLabel: "PREDUGO" }],
  ])("refuses %s", (_, body) => {
    expect(Value.Check(OpsInstitutionBrandingInput, body)).toBe(false);
  });
});
