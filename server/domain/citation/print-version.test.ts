import { expect, it } from "vitest";

import {
  isKnownPrintVersion,
  KNOWN_PRINT_VERSIONS,
  RECORDED_PRINT_VERSION,
} from "./print-version.ts";

it("records only a version this code can print, in the form the database takes", () => {
  expect(isKnownPrintVersion(RECORDED_PRINT_VERSION)).toBe(true);
  expect(String(RECORDED_PRINT_VERSION)).toMatch(/^[1-9][0-9]{0,5}$/u);
});

it("knows version 1 for as long as there are submissions from before the record", () => {
  expect(KNOWN_PRINT_VERSIONS).toContain(1);
});

it.each([null, 0, -1, 1.5, Math.max(...KNOWN_PRINT_VERSIONS) + 1])(
  "does not know %s",
  (version) => {
    expect(isKnownPrintVersion(version)).toBe(false);
  },
);
