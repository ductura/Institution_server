// LTI13-SRV: the configuration of the LTI 1.3 tool from the environment: all three
// secrets or none; anything malformed is a start-up problem that names only the
// variables, never a value. Invented registrations and a key made here.
import { generateKeyPairSync } from "node:crypto";

import { describe, expect, it } from "vitest";

import { lti13ConfigFrom, lti13Problems, parseLti13Platforms } from "./config.ts";

const PEM = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString();
const SHORT = generateKeyPairSync("rsa", { modulusLength: 1024 })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString();
const EC = generateKeyPairSync("ec", { namedCurve: "P-256" })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString();
const REGISTRATION = {
  institution: "fak-a",
  issuer: "https://lms.example.invalid",
  clientId: "klijent-1",
  authorizationEndpoint: "https://lms.example.invalid/auth",
  jwksUri: "https://lms.example.invalid/jwks",
  tokenEndpoint: "https://lms.example.invalid/token",
  deploymentIds: ["postava-1"],
  aaiIdentityClaim: "ext_user_username",
};
const ENV = {
  DUCTURA_LTI13_PLATFORMS: JSON.stringify([REGISTRATION]),
  DUCTURA_LTI13_TOOL_KEY: PEM,
  DUCTURA_LTI13_TOOL_KEY_ID: "alat-1",
};
const ORIGIN = "https://ductura.example.invalid";

describe("lti13ConfigFrom", () => {
  it("is off with none of the three, and off without a tool origin", () => {
    expect(lti13ConfigFrom({}, ORIGIN)).toBeNull();
    expect(lti13ConfigFrom(ENV, null)).toBeNull();
    expect(lti13Problems({})).toEqual([]);
  });

  it("reads the registrations and the key; a PEM with \\n escapes is read too", () => {
    const config = lti13ConfigFrom(ENV, ORIGIN)!;
    expect(config.registrations).toEqual([REGISTRATION]);
    expect(config.signer.kid).toBe("alat-1");
    expect(config.toolOrigin).toBe(ORIGIN);
    const escaped = { ...ENV, DUCTURA_LTI13_TOOL_KEY: PEM.replace(/\n/gu, "\\n") };
    expect(lti13ConfigFrom(escaped, ORIGIN)?.signer.publicJwk).toEqual(config.signer.publicJwk);
  });

  it.each([
    ["only the platforms", { DUCTURA_LTI13_PLATFORMS: ENV.DUCTURA_LTI13_PLATFORMS }],
    ["no key id", { ...ENV, DUCTURA_LTI13_TOOL_KEY_ID: "" }],
    ["a key id with a space", { ...ENV, DUCTURA_LTI13_TOOL_KEY_ID: "alat 1" }],
    ["a key that is no PEM", { ...ENV, DUCTURA_LTI13_TOOL_KEY: "tajna" }],
    ["an RSA key under 2048 bits", { ...ENV, DUCTURA_LTI13_TOOL_KEY: SHORT }],
    ["an EC key", { ...ENV, DUCTURA_LTI13_TOOL_KEY: EC }],
    ["platforms that are no JSON", { ...ENV, DUCTURA_LTI13_PLATFORMS: "[" }],
  ])("refuses %s, naming only the variables", (_what, env) => {
    expect(() => lti13ConfigFrom(env, ORIGIN)).toThrow();
    const problems = lti13Problems(env);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("DUCTURA_LTI13_TOOL_KEY");
    expect(problems[0]).not.toContain("BEGIN");
    expect(problems[0]).not.toContain("lms.example.invalid");
  });
});

describe("parseLti13Platforms", () => {
  it.each([
    ["an empty list", []],
    ["an http endpoint", [{ ...REGISTRATION, jwksUri: "http://lms.example.invalid/jwks" }]],
    ["an extra key", [{ ...REGISTRATION, secret: "x" }]],
    ["a missing institution", [{ ...REGISTRATION, institution: undefined }]],
    ["an institution that is no slug", [{ ...REGISTRATION, institution: "Fak A" }]],
    ["no deployment", [{ ...REGISTRATION, deploymentIds: [] }]],
    ["a deployment twice", [{ ...REGISTRATION, deploymentIds: ["d", "d"] }]],
    ["no identity claim", [{ ...REGISTRATION, aaiIdentityClaim: undefined }]],
    ["an unknown identity claim", [{ ...REGISTRATION, aaiIdentityClaim: "email" }]],
    ["the same issuer and client twice", [REGISTRATION, { ...REGISTRATION, institution: "fak-b" }]],
  ])("refuses %s", (_what, list) => {
    expect(() => parseLti13Platforms(JSON.stringify(list))).toThrow();
  });

  it("takes two clients of one issuer", () => {
    const two = [REGISTRATION, { ...REGISTRATION, clientId: "klijent-2", institution: "fak-b" }];
    expect(parseLti13Platforms(JSON.stringify(two))).toHaveLength(2);
  });
});
