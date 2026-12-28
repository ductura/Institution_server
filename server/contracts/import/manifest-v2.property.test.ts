import { Value } from "@sinclair/typebox/value";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  ImportManifestV2,
  IMPORT_MANIFEST_SCHEMA_V2,
  IMPORT_OMITTED_KINDS_V2,
  parseImportManifestV2,
} from "./manifest-v2.ts";

// UVOZ-DOCX-FUSNOTE-SRV (ADR docs/adr/import-manifest-v2.md): the published
// TypeBox schema of manifest v2 and the hand-written reader give the same
// answer; the reader is stricter only where a schema cannot speak (list
// order, a real minute). All data is invented.

const docx = (): Record<string, unknown> => ({
  manifestSchema: IMPORT_MANIFEST_SCHEMA_V2,
  importId: "0b5c2a7e-3f1d-4c8e-9a6b-1d2e3f4a5b6c",
  documentId: "dokument-izmisljeni-uvoz",
  importKind: "file-upload",
  fileFormat: "docx",
  contentSchemaVersion: 4,
  rawSha256: "1".repeat(64),
  rawByteLength: 48213,
  contentSha256: "2".repeat(64),
  traces: [{ traceKind: "comment", count: 2 }],
  omitted: [{ omittedKind: "image", count: 3 }],
});

describe("import manifest v2: schema and reader agree", () => {
  const absent = Symbol("absent");
  const field = {
    manifestSchema: [IMPORT_MANIFEST_SCHEMA_V2, "ductus-import-manifest-v1", 2],
    importKind: ["file-upload", "cloud-version", "email"],
    fileFormat: ["docx", "pdf", "odt", "DOCX"],
    contentSchemaVersion: [4, 5, 2, absent, 3],
    traces: [
      [],
      absent,
      [
        { traceKind: "insertion", count: 1 },
        { traceKind: "comment", count: 1 },
      ],
    ],
    omitted: [
      [{ omittedKind: "field", count: 1 }],
      absent,
      [],
      [
        { omittedKind: "table", count: 1 },
        { omittedKind: "image", count: 1 },
      ],
      [{ omittedKind: "image", count: 0 }],
    ],
    savedAt: [absent, "2026-11-30T08:15:00.000Z", "2026-02-30T08:15:00.000Z"],
  } as const;
  const pick = <T>(values: readonly T[]) =>
    fc.oneof(
      { arbitrary: fc.constant(values[0] as T), weight: 8 },
      { arbitrary: fc.constantFrom(...values), weight: 2 },
    );
  const manifest = fc
    .record(
      Object.fromEntries(
        Object.entries(field as Record<string, readonly unknown[]>).map(([key, values]) => [
          key,
          pick(values),
        ]),
      ),
    )
    .map((choice) => {
      const value: Record<string, unknown> = docx();
      for (const [key, chosen] of Object.entries(choice as Record<string, unknown>)) {
        if (chosen === absent) delete value[key];
        else value[key] = chosen;
      }
      return value;
    });
  /** Where the schema cannot speak: list order and a real minute. */
  function onlySchemaCanMiss(value: Record<string, unknown>): boolean {
    const ordered = (list: unknown, key: string, kinds: readonly string[]) =>
      !Array.isArray(list) ||
      list.every((t, i) => i === 0 || kinds.indexOf(t[key]) > kinds.indexOf(list[i - 1][key]));
    const at = value.savedAt;
    const realMinute = typeof at !== "string" || new Date(Date.parse(at)).toISOString() === at;
    return !(
      ordered(value.traces, "traceKind", ["comment", "deletion", "insertion"]) &&
      ordered(value.omitted, "omittedKind", IMPORT_OMITTED_KINDS_V2) &&
      realMinute
    );
  }

  it("whatever the reader accepts, the schema accepts; the schema accepts more only where it cannot speak", async () => {
    const seen = { accepted: 0, rejected: 0 };
    await fc.assert(
      fc.property(manifest, (value) => {
        const read = parseImportManifestV2(value).ok;
        const schema = Value.Check(ImportManifestV2, value);
        seen[read ? "accepted" : "rejected"] += 1;
        if (read) expect(schema).toBe(true);
        if (schema && !read) expect(onlySchemaCanMiss(value)).toBe(true);
      }),
      { numRuns: 2000 },
    );
    expect(seen.accepted).toBeGreaterThan(50);
    expect(seen.rejected).toBeGreaterThan(50);
  });
});
