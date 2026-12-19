// ED-OGL-POPISI-SRV: the constants of document v5 that @ductura/contracts
// publishes (document/format-v5.json) are the domain's own. A cross-area test,
// as tests/contracts/evidence-domain.test.ts: server/contracts and
// server/domain may not import each other (docs/server-map.md §2).
import { describe, expect, it } from "vitest";

import { DOCUMENT_FORMAT_V5 } from "../../server/contracts/index.ts";
import {
  DOCUMENT_SCHEMA_VERSION_V5,
  EDIT_STEP_FORMAT_V5,
  LIST_LEVELS,
  MARK_V5_ORDER,
  MAX_PARAGRAPH_INDENT,
  PARAGRAPH_ALIGNMENTS,
  validateDocumentV5,
} from "../../server/domain/index.ts";

describe("document/format-v5.json and the domain", () => {
  it("holds the domain's version, step format and constants", () => {
    expect(DOCUMENT_FORMAT_V5.schemaVersion).toBe(DOCUMENT_SCHEMA_VERSION_V5);
    expect(DOCUMENT_FORMAT_V5.stepFormat).toBe(EDIT_STEP_FORMAT_V5);
    expect(DOCUMENT_FORMAT_V5.paragraphAlignments).toEqual(PARAGRAPH_ALIGNMENTS);
    expect(DOCUMENT_FORMAT_V5.maxParagraphIndent).toBe(MAX_PARAGRAPH_INDENT);
    expect(DOCUMENT_FORMAT_V5.listLevels).toBe(LIST_LEVELS);
    expect(DOCUMENT_FORMAT_V5.markOrder).toEqual(MARK_V5_ORDER);
  });

  it("describes what the validator accepts at each bound", () => {
    const doc = (nodes: unknown[], marks: unknown[] = []) => ({
      schemaVersion: DOCUMENT_FORMAT_V5.schemaVersion,
      sources: [],
      nodes: [
        ...nodes,
        {
          type: "paragraph",
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa0",
          children: [{ type: "text", text: "Primjer", marks }],
        },
      ],
    });
    const paragraph = (fields: object) => ({
      type: "paragraph",
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
      children: [],
      ...fields,
    });
    for (const align of DOCUMENT_FORMAT_V5.paragraphAlignments) {
      expect(validateDocumentV5(doc([paragraph({ align })])).ok, align).toBe(true);
    }
    const max = DOCUMENT_FORMAT_V5.maxParagraphIndent;
    expect(validateDocumentV5(doc([paragraph({ indent: max })])).ok).toBe(true);
    expect(validateDocumentV5(doc([paragraph({ indent: max + 1 })])).ok).toBe(false);
    const item = (level: number) => ({
      type: "bulletItem",
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
      level,
      children: [],
    });
    expect(validateDocumentV5(doc([item(DOCUMENT_FORMAT_V5.listLevels - 1)])).ok).toBe(true);
    expect(validateDocumentV5(doc([item(DOCUMENT_FORMAT_V5.listLevels)])).ok).toBe(false);
    const plain = DOCUMENT_FORMAT_V5.markOrder.filter(
      (mark) => !["sub", "highlight", "lang", "link", "paste"].includes(mark),
    );
    expect(validateDocumentV5(doc([], plain)).ok).toBe(true);
  });
});
