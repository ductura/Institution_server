import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { jcsUtf8Bytes } from "../forensics/index.ts";
import { REVISION_ZERO_V5_JCS, REVISION_ZERO_V5_SHA256 } from "./revision-zero.ts";
import {
  DOCUMENT_COLORS,
  LAYOUT_BOUNDS,
  LAYOUT_FLAGS,
  MARK_V5_ORDER,
  IMAGE_ANNOTATION_FIELDS,
  IMAGE_ANNOTATION_KINDS,
  TABLE_CELL_ALIGN_FIELDS,
  TABLE_LOOK_FIELDS,
  TABLE_NOTE_FIELDS,
} from "./schema.ts";
import { validateVersionedDocument, type ValidationError } from "./validate.ts";
import { validateDocumentV4, validateDocumentV5 } from "./validate-v4.ts";

// Golden vectors of document v5 (docs/contracts/document-schema-v5.md §12;
// ED-OGL-POPISI-SRV). Derived outside this code; compared as written, never
// regenerated from the code under test.

type Accepted = { name: string; value: unknown; utf8Hex: string; sha256: string };
type Rejected = { name: string; value: unknown; errors: [string, string][] };

const VECTORS = (() => {
  const bytes = readFileSync(new URL("./golden-vectors-v5.json", import.meta.url));
  if (bytes.some((byte) => byte > 0x7e || byte === 0x0d))
    throw new Error("vectors must be ASCII with LF");
  return JSON.parse(bytes.toString("latin1")) as {
    documentsV5: Accepted[];
    rejectedDocumentsV5: Rejected[];
    rejectedAsV4: Rejected[];
  };
})();

const errorsOf = (outcome: { ok: true } | { ok: false; errors: readonly ValidationError[] }) =>
  outcome.ok ? [] : outcome.errors.map((error) => [error.path, error.code]);

describe("golden vectors of document v5", () => {
  it.each(VECTORS.documentsV5)("$name is accepted with the same bytes and hash", (vector) => {
    const bytes = Buffer.from(vector.utf8Hex, "hex");
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(vector.sha256);
    const outcome = validateDocumentV5(vector.value);
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(Buffer.from(jcsUtf8Bytes(outcome.doc)).toString("hex")).toBe(vector.utf8Hex);
    }
    // The bytes themselves parse back to a document with the same JCS, by either reader.
    for (const read of [validateDocumentV5, validateVersionedDocument]) {
      const reparsed = read(JSON.parse(bytes.toString("utf8")));
      expect(reparsed.ok && Buffer.from(jcsUtf8Bytes(reparsed.doc)).toString("hex")).toBe(
        vector.utf8Hex,
      );
    }
    // A v5 document is never a v4 one.
    expect(validateDocumentV4(vector.value).ok).toBe(false);
  });

  it.each(VECTORS.rejectedDocumentsV5)("$name is refused with exactly its errors", (vector) => {
    expect(errorsOf(validateDocumentV5(vector.value))).toEqual(vector.errors);
  });

  it.each(VECTORS.rejectedAsV4)("$name is refused by v4 with exactly its errors", (vector) => {
    expect(errorsOf(validateDocumentV4(vector.value))).toEqual(vector.errors);
    // The same document relabelled 5 is a valid v5 document.
    expect(validateDocumentV5({ ...(vector.value as object), schemaVersion: 5 }).ok).toBe(true);
  });

  it("holds revision zero of v5 with the contract's bytes and hash", () => {
    const zero = VECTORS.documentsV5.find((vector) => vector.name === "v5-revision-zero")!;
    expect(Buffer.from(zero.utf8Hex, "hex").toString("utf8")).toBe(REVISION_ZERO_V5_JCS);
    expect(zero.sha256).toBe(REVISION_ZERO_V5_SHA256);
  });

  it("holds a chart source whose hash is the JCS of the table's header and rows (§2.7)", () => {
    const vector = VECTORS.documentsV5.find(({ name }) => name === "v5-image-chart-source")!;
    const [table, image] = (
      vector.value as {
        nodes: [
          { id: string; header: boolean; rows: string[][] },
          { chartSource: { tableId: string; tableSha256: string } },
        ];
      }
    ).nodes;
    const data = jcsUtf8Bytes({ header: table.header, rows: table.rows });
    expect(image.chartSource.tableId).toBe(table.id);
    expect(image.chartSource.tableSha256).toBe(createHash("sha256").update(data).digest("hex"));
  });

  it("holds the same table data under a chart whatever its look and its note (§2.7)", () => {
    const dataOf = (name: string) => {
      const [table] = (
        VECTORS.documentsV5.find((vector) => vector.name === name)!.value as {
          nodes: [{ header: boolean; rows: string[][] }];
        }
      ).nodes;
      return Buffer.from(jcsUtf8Bytes({ header: table.header, rows: table.rows })).toString("hex");
    };
    expect(dataOf("v5-table-cell-aligns")).toBe(dataOf("v5-table-look-narrowest-column"));
    expect(dataOf("v5-table-lines-and-note")).toBe(dataOf("v5-table-cell-aligns"));
  });

  it("covers align, indent, every list level, strike and the table and image fields", () => {
    const text = JSON.stringify(VECTORS.documentsV5.map((vector) => vector.value));
    for (const align of ["left", "center", "right", "justify"]) {
      expect(text).toContain(`"align":"${align}"`);
    }
    for (const indent of [0, 5]) expect(text).toContain(`"indent":${indent}`);
    for (let level = 0; level <= 8; level += 1) expect(text).toContain(`"level":${level}`);
    expect(text).toContain('"strike"');
    for (const field of [
      "alt",
      "columnWidths",
      "wrap",
      "chartSource",
      ...IMAGE_ANNOTATION_FIELDS,
      ...TABLE_LOOK_FIELDS,
      ...TABLE_CELL_ALIGN_FIELDS,
      ...TABLE_NOTE_FIELDS,
    ]) {
      expect(text).toContain(`"${field}":`);
    }
    for (const kind of IMAGE_ANNOTATION_KINDS) expect(text).toContain(`"kind":"${kind}"`);
    // The marks and the layout (§3, §2.18).
    for (const mark of MARK_V5_ORDER) expect(text).toContain(`"${mark}"`);
    for (const color of DOCUMENT_COLORS) expect(text).toContain(`"color":"${color}"`);
    for (const key of [...Object.keys(LAYOUT_BOUNDS), ...LAYOUT_FLAGS, "border", "shading"]) {
      expect(text).toContain(`"${key}":`);
    }
  });
});
