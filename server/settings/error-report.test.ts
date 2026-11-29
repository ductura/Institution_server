import { describe, expect, it } from "vitest";

import { errorReportEnvironment, errorReportProblems, errorReportSettings } from "./index.ts";

// DAN-1567. Invented DSNs only.
/** An environment with the one variable; the name is not camelCase, so no object literal. */
const dsnEnv = (value: string): Record<string, string> =>
  Object.fromEntries([["SENTRY_DSN", value]]);
const DSN = "https://abcd1234abcd1234@monitor.example.invalid/7";

describe("SENTRY_DSN", () => {
  it("is off when unset, and an inherited key counts as unset", () => {
    expect(errorReportSettings({})).toBeNull();
    expect(errorReportProblems({})).toEqual([]);
    const inherited = Object.create(dsnEnv(DSN)) as Record<string, string>;
    expect(errorReportSettings(inherited)).toBeNull();
    expect(errorReportProblems(inherited)).toEqual([]);
  });

  it("reads the endpoint and the public key of a usable DSN", () => {
    expect(errorReportSettings(dsnEnv(DSN))).toEqual({
      endpoint: "https://monitor.example.invalid/api/7/envelope/",
      publicKey: "abcd1234abcd1234",
    });
    expect(errorReportProblems(dsnEnv(DSN))).toEqual([]);
  });

  it("accepts a long Sentry project number", () => {
    const long = "https://abcd1234abcd1234@monitor.example.invalid/4501234567890123";
    expect(errorReportSettings(dsnEnv(long))?.endpoint).toBe(
      "https://monitor.example.invalid/api/4501234567890123/envelope/",
    );
    expect(errorReportProblems(dsnEnv(long))).toEqual([]);
  });

  it("treats an empty value as off, as Render leaves a declared variable", () => {
    expect(errorReportSettings(dsnEnv(""))).toBeNull();
    expect(errorReportProblems(dsnEnv(""))).toEqual([]);
  });

  it("refuses anything else by variable name only, never by value", () => {
    for (const bad of [
      "http://abcd1234abcd1234@monitor.example.invalid/7",
      "https://monitor.example.invalid/7",
      "https://abcd1234abcd1234:secretvalue@monitor.example.invalid/7",
      "https://abcd1234abcd1234@monitor.example.invalid/7/extra",
      "https://abcd1234abcd1234@monitor.example.invalid/0",
      " " + DSN,
    ]) {
      const env = dsnEnv(bad);
      expect(errorReportSettings(env), bad).toBeNull();
      const problems = errorReportProblems(env);
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain("SENTRY_DSN");
      expect(problems[0]).not.toContain("example.invalid");
      expect(problems[0]).not.toContain("secretvalue");
    }
  });

  it("refuses a getter without calling it", () => {
    let called = false;
    const env = Object.defineProperty({}, "SENTRY_DSN", {
      enumerable: true,
      get() {
        called = true;
        return DSN;
      },
    }) as Record<string, string>;
    expect(errorReportSettings(env)).toBeNull();
    expect(errorReportProblems(env)).toHaveLength(1);
    expect(called).toBe(false);
  });
});

describe("errorReportEnvironment", () => {
  it("is production unless NODE_ENV is development or test, or the staging switch is set", () => {
    expect(errorReportEnvironment({})).toBe("production");
    expect(errorReportEnvironment({ NODE_ENV: "development" })).toBe("development");
    expect(errorReportEnvironment({ NODE_ENV: "test" })).toBe("development");
    expect(errorReportEnvironment({ NODE_ENV: "production" })).toBe("production");
    expect(
      errorReportEnvironment({
        DUCTURA_DEPLOYMENT: "staging",
        APP_ORIGIN: "https://staging.example.invalid",
      }),
    ).toBe("staging");
  });
});
