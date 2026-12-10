// PROC-META-SRV: the hand-written check of the file-facts record agrees with its schema on
// every sample, accepted and refused. All values are invented.
import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";

import {
  IMPORT_FILE_FACT_APPLICATIONS,
  IMPORT_FILE_FACT_KEYS,
  ImportFileFactsV1,
  isImportFileFactsV1,
  MAX_IMPORT_FILE_FACT_COUNT,
  MAX_IMPORT_FILE_FACT_MINUTES,
} from "./file-facts.ts";

const FULL = {
  createdAt: "2026-11-02T08:15Z",
  modifiedAt: "2026-11-20T21:03",
  editingMinutes: 134,
  revisionCount: 7,
  application: "Microsoft Word",
  applicationVersion: "16.0000",
  trackedChangeCount: 3,
  rsidCount: 3,
};
const EMPTY = Object.fromEntries(IMPORT_FILE_FACT_KEYS.map((key) => [key, null]));

const SAMPLES: unknown[] = [
  FULL,
  EMPTY,
  ...IMPORT_FILE_FACT_APPLICATIONS.map((application) => ({ ...FULL, application })),
  { ...FULL, editingMinutes: MAX_IMPORT_FILE_FACT_MINUTES },
  { ...FULL, editingMinutes: MAX_IMPORT_FILE_FACT_MINUTES + 1 },
  { ...FULL, revisionCount: MAX_IMPORT_FILE_FACT_COUNT },
  { ...FULL, revisionCount: MAX_IMPORT_FILE_FACT_COUNT + 1 },
  { ...FULL, rsidCount: -1 },
  { ...FULL, trackedChangeCount: 1.5 },
  { ...FULL, trackedChangeCount: "3" },
  { ...FULL, createdAt: "2026-11-02T08:15:00Z" },
  { ...FULL, createdAt: "2026-11-02T08:15Z\n" },
  { ...FULL, createdAt: "1899-11-02T08:15Z" },
  { ...FULL, createdAt: "2026-11-02T24:15Z" },
  { ...FULL, applicationVersion: "1.2.3.4" },
  { ...FULL, applicationVersion: "1.2.3.4.5" },
  { ...FULL, applicationVersion: "16.0 " },
  { ...FULL, application: "Lorem Ipsumović" },
  { ...FULL, application: "" },
  { ...FULL, author: "Lorem Ipsumović" },
  { ...FULL, author: null },
  Object.fromEntries(Object.entries(FULL).filter(([key]) => key !== "rsidCount")),
  [FULL],
  null,
  "facts",
];

describe("file facts record", () => {
  it.each(SAMPLES.map((sample, index) => [index, sample]))(
    "sample %i: the check agrees with the schema",
    (_index, sample) => {
      expect(isImportFileFactsV1(sample)).toBe(Value.Check(ImportFileFactsV1, sample));
    },
  );

  it("accepts the full and the empty record, and a name nowhere", () => {
    expect(isImportFileFactsV1(FULL)).toBe(true);
    expect(isImportFileFactsV1(EMPTY)).toBe(true);
    expect(isImportFileFactsV1({ ...FULL, application: "Lorem Ipsumović" })).toBe(false);
    expect(isImportFileFactsV1(Object.assign(Object.create({ author: "x" }), FULL))).toBe(false);
  });
});
