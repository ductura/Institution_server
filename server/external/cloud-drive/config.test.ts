import { describe, expect, it } from "vitest";

import {
  APPROVED_PROVIDERS,
  cloudDriveConfigOf,
  cloudDriveProblems,
  DEFAULT_MICROSOFT_TENANT,
} from "./index.ts";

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
    const google = {
      ["CLOUD_IMPORT_GOOGLE_CLIENT_ID"]: "izmisljeni-google",
      ["CLOUD_IMPORT_GOOGLE_CLIENT_SECRET"]: "izmisljena-tajna",
    };
    expect(cloudDriveConfigOf(google)).toEqual({
      microsoft: null,
      google: { clientId: "izmisljeni-google", clientSecret: "izmisljena-tajna" },
    });
  });

  it("keeps Microsoft off even with its variables until the owner approves it (D-198 t. 5)", () => {
    expect(APPROVED_PROVIDERS.has("microsoft")).toBe(false);
    expect(DEFAULT_MICROSOFT_TENANT).toBe("organizations");
    expect(cloudDriveConfigOf(MS).microsoft).toBeNull();
    expect(
      cloudDriveConfigOf({ ...MS, ["CLOUD_IMPORT_MICROSOFT_TENANT"]: "fakultet.example.invalid" })
        .microsoft,
    ).toBeNull();
    expect(cloudDriveProblems(MS)).toEqual([]);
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
