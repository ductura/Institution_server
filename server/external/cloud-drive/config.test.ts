import { describe, expect, it } from "vitest";

import { cloudDriveConfigOf, cloudDriveProblems, DEFAULT_MICROSOFT_TENANT } from "./index.ts";

const MS = {
  ["CLOUD_IMPORT_MICROSOFT_CLIENT_ID"]: "izmisljeni-ms",
  ["CLOUD_IMPORT_MICROSOFT_CLIENT_SECRET"]: "izmisljena-tajna",
};

describe("cloud-drive configuration from the environment", () => {
  it("is off without variables, with no problem", () => {
    expect(cloudDriveConfigOf({})).toEqual({ microsoft: null, google: null });
    expect(cloudDriveProblems({})).toEqual([]);
  });

  it("turns a provider on only with both its variables", () => {
    expect(cloudDriveConfigOf(MS)).toEqual({
      microsoft: {
        clientId: "izmisljeni-ms",
        clientSecret: "izmisljena-tajna",
        tenant: DEFAULT_MICROSOFT_TENANT,
      },
      google: null,
    });
    expect(
      cloudDriveConfigOf({ ...MS, ["CLOUD_IMPORT_MICROSOFT_TENANT"]: "fakultet.example.invalid" })
        .microsoft?.tenant,
    ).toBe("fakultet.example.invalid");
  });

  it("names a half pair and a bad tenant by variable, never by value, and keeps them off", () => {
    const env = {
      ["CLOUD_IMPORT_GOOGLE_CLIENT_ID"]: "izmisljeni-google",
      ...MS,
      ["CLOUD_IMPORT_MICROSOFT_TENANT"]: "../tajno",
    };
    const problems = cloudDriveProblems(env);
    expect(problems).toEqual([
      "CLOUD_IMPORT_GOOGLE_CLIENT_SECRET is missing while CLOUD_IMPORT_GOOGLE_CLIENT_ID is set",
      "CLOUD_IMPORT_MICROSOFT_TENANT is not a tenant",
    ]);
    expect(problems.join(" ")).not.toContain("izmisljen");
    expect(cloudDriveConfigOf(env)).toEqual({ microsoft: null, google: null });
  });
});
