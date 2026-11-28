// F4S-16: a development or test build never starts on a public https address.
// Public examples use the production domain; local ones loopback and the
// special-use names local work and CI run on.
import { describe, expect, it } from "vitest";

import {
  isLocalHost,
  isPublicHttpsAddress,
  nonProductionAddressProblems,
} from "./non-production.ts";

const PUBLIC = "https://ductura.org";

describe("isLocalHost", () => {
  it.each([
    "localhost",
    "LOCALHOST.",
    "web.localhost",
    "127.0.0.1",
    "127.10.20.30",
    "[::1]",
    "ductura.invalid",
    "ductura.example.invalid",
    "stog.test",
    "primjer.example",
    "lab.local",
    "db.internal",
  ])("%s is local", (host) => {
    expect(isLocalHost(host)).toBe(true);
  });

  it.each([
    "ductura.org",
    "app.ductura.org",
    "fakultet.hr",
    "invalid.hr",
    "localhost.hr",
    "10.0.0.5",
    "128.0.0.1",
    "127.0.0.256",
    "[::2]",
    "web",
    "",
  ])("%s is not local", (host) => {
    expect(isLocalHost(host)).toBe(false);
  });
});

describe("isPublicHttpsAddress", () => {
  it("is true only for https on a host that is not local", () => {
    expect(isPublicHttpsAddress(PUBLIC)).toBe(true);
    expect(isPublicHttpsAddress("https://app.ductura.org/api/v1/auth/callback")).toBe(true);
    expect(isPublicHttpsAddress("http://ductura.org")).toBe(false);
    expect(isPublicHttpsAddress("https://localhost:3000")).toBe(false);
    expect(isPublicHttpsAddress("https://ductura.invalid")).toBe(false);
    expect(isPublicHttpsAddress("not a url")).toBe(false);
    expect(isPublicHttpsAddress(undefined)).toBe(false);
  });
});

describe("nonProductionAddressProblems", () => {
  it.each(["development", "test"])("refuses NODE_ENV %s with a public https APP_ORIGIN", (env) => {
    expect(nonProductionAddressProblems({ NODE_ENV: env, APP_ORIGIN: PUBLIC })).toEqual([
      "NODE_ENV development or test is refused with a public https APP_ORIGIN",
    ]);
  });

  it("refuses a public https OIDC_REDIRECT_URI too, naming each variable once", () => {
    expect(
      nonProductionAddressProblems({
        NODE_ENV: "test",
        APP_ORIGIN: PUBLIC,
        OIDC_REDIRECT_URI: `${PUBLIC}/api/v1/auth/callback`,
      }),
    ).toEqual([
      "NODE_ENV development or test is refused with a public https APP_ORIGIN",
      "NODE_ENV development or test is refused with a public https OIDC_REDIRECT_URI",
    ]);
  });

  it("never names the value", () => {
    const canary = "https://kanarinac-f4s16.org";
    const problems = nonProductionAddressProblems({ NODE_ENV: "test", APP_ORIGIN: canary });
    expect(problems).toHaveLength(1);
    expect(problems.join(" ")).not.toContain("kanarinac");
  });

  it.each([
    ["production on a public origin", { NODE_ENV: "production", APP_ORIGIN: PUBLIC }],
    ["NODE_ENV unset on a public origin", { APP_ORIGIN: PUBLIC }],
    ["a misspelt NODE_ENV (production)", { NODE_ENV: "Test", APP_ORIGIN: PUBLIC }],
    ["test on loopback", { NODE_ENV: "test", APP_ORIGIN: "http://localhost:3000" }],
    ["test on https loopback", { NODE_ENV: "test", APP_ORIGIN: "https://127.0.0.1:4000" }],
    ["test on a .invalid origin", { NODE_ENV: "test", APP_ORIGIN: "https://ductura.invalid" }],
    ["development over plain http", { NODE_ENV: "development", APP_ORIGIN: "http://ductura.org" }],
    ["development without addresses", { NODE_ENV: "development" }],
  ])("accepts %s", (_name, env) => {
    expect(nonProductionAddressProblems(env)).toEqual([]);
  });

  it("reads only own data properties", () => {
    const inherited = Object.create({ NODE_ENV: "test" }) as Record<string, string>;
    inherited.APP_ORIGIN = PUBLIC;
    expect(nonProductionAddressProblems(inherited)).toEqual([]);
    const getter = { APP_ORIGIN: PUBLIC } as Record<string, string>;
    Object.defineProperty(getter, "NODE_ENV", { get: () => "test", enumerable: true });
    expect(nonProductionAddressProblems(getter)).toEqual([]);
  });
});
