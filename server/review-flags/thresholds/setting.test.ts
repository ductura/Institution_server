// The institution's thresholds of fast writing and few revisions: none unless exactly set.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  readReviewFlagsSetting,
  readReviewFlagsSettingFile,
  REVIEW_FLAGS_SETTING_FORMAT,
  REVIEW_FLAGS_SETTING_NONE,
} from "./index.ts";

const SET = {
  format: REVIEW_FLAGS_SETTING_FORMAT,
  fastWritingInputsPerMinute: 600,
  fewRevisionsChanges: 12,
};

describe("readReviewFlagsSetting", () => {
  it("reads exactly the set object", () => {
    expect(readReviewFlagsSetting(SET)).toEqual({
      fastWritingInputsPerMinute: 600,
      fewRevisionsChanges: 12,
    });
  });

  it("keeps null as not set, one by one", () => {
    expect(readReviewFlagsSetting({ ...SET, fewRevisionsChanges: null })).toEqual({
      fastWritingInputsPerMinute: 600,
      fewRevisionsChanges: null,
    });
  });

  it.each([
    ["nothing", undefined],
    ["null", null],
    ["an array", [SET]],
    ["another format", { ...SET, format: "ductura-faculty-review-flags-v2" }],
    ["an extra key", { ...SET, pasted: 10 }],
    ["a missing key", { format: SET.format, fastWritingInputsPerMinute: 600 }],
    ["zero", { ...SET, fewRevisionsChanges: 0 }],
    ["a negative number", { ...SET, fastWritingInputsPerMinute: -1 }],
    ["a fraction", { ...SET, fastWritingInputsPerMinute: 1.5 }],
    ["a string", { ...SET, fewRevisionsChanges: "12" }],
    ["too fast to mean anything", { ...SET, fastWritingInputsPerMinute: 60_001 }],
    ["too many changes", { ...SET, fewRevisionsChanges: 100_001 }],
  ])("sets neither for %s", (_name, value) => {
    expect(readReviewFlagsSetting(value)).toBe(REVIEW_FLAGS_SETTING_NONE);
  });
});

describe("readReviewFlagsSettingFile", () => {
  let root: string | undefined;
  afterEach(() => {
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });
  const write = (slug: string, text: string) => {
    root ??= mkdtempSync(join(tmpdir(), "review-flags-setting-"));
    mkdirSync(join(root, slug), { recursive: true });
    writeFileSync(join(root, slug, "review-flags.json"), text);
    return root;
  };

  it("reads a set file", () => {
    const dir = write("izmisljeni-fakultet", JSON.stringify(SET));
    expect(readReviewFlagsSettingFile(dir, "izmisljeni-fakultet").fewRevisionsChanges).toBe(12);
  });

  it("sets neither for a missing file, a missing or bad slug, broken JSON and an oversized file", () => {
    const dir = write("izmisljeni-fakultet", "{not json");
    expect(readReviewFlagsSettingFile(dir, "izmisljeni-fakultet")).toBe(REVIEW_FLAGS_SETTING_NONE);
    expect(readReviewFlagsSettingFile(dir, "drugi-fakultet")).toBe(REVIEW_FLAGS_SETTING_NONE);
    expect(readReviewFlagsSettingFile(dir, null)).toBe(REVIEW_FLAGS_SETTING_NONE);
    write("dobar", JSON.stringify(SET));
    expect(readReviewFlagsSettingFile(dir, "../dobar")).toBe(REVIEW_FLAGS_SETTING_NONE);
    write("veliki-fakultet", JSON.stringify({ ...SET, pad: "x".repeat(2048) }));
    expect(readReviewFlagsSettingFile(dir, "veliki-fakultet")).toBe(REVIEW_FLAGS_SETTING_NONE);
  });

  it("sets neither for every faculty in the repository (no defaults; only the owner's PR sets one)", () => {
    for (const slug of readdirSync("config/faculties")) {
      expect(readReviewFlagsSettingFile("config/faculties", slug)).toBe(REVIEW_FLAGS_SETTING_NONE);
    }
  });
});
