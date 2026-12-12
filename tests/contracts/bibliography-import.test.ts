// SRV-LIT-UVOZ: the closed sets of the contract (server/contracts/routes/student-sources.ts, which
// takes nothing from the server) equal the ones of server/domain/bibliography-import. A cross-area
// test, as tests/contracts/evidence-domain.test.ts.
import { describe, expect, it } from "vitest";

import {
  BIBLIOGRAPHY_BODY_MAX_BYTES,
  BIBLIOGRAPHY_FORMATS,
  BIBLIOGRAPHY_REJECTIONS,
  BIBLIOGRAPHY_TEXT_MAX,
  ROUTES,
} from "../../server/contracts/index.ts";
import {
  IMPORT_FORMATS,
  MAX_IMPORT_ENTRIES,
  MAX_IMPORT_TEXT_LENGTH,
  planImport,
  type RejectionReason,
} from "../../server/domain/index.ts";

describe("bibliography import: contract and domain agree", () => {
  it("the formats, the limits and every refusal reason the domain can give", () => {
    expect([...BIBLIOGRAPHY_FORMATS]).toEqual([...IMPORT_FORMATS]);
    expect(BIBLIOGRAPHY_TEXT_MAX).toBe(MAX_IMPORT_TEXT_LENGTH);
    expect(MAX_IMPORT_ENTRIES).toBe(500);
    const reasons: readonly RejectionReason[] = [
      "missing_title",
      "missing_author",
      "missing_field",
      "unsupported_type",
      "invalid_record",
      "list_full",
    ];
    expect([...BIBLIOGRAPHY_REJECTIONS].sort()).toEqual([...reasons].sort());
  });

  it("an entry list the contract's response schema allows is all the planner can give", () => {
    const text = JSON.stringify(
      Array.from({ length: MAX_IMPORT_ENTRIES }, (_, i) => ({
        type: "book",
        title: `Izmišljeni naslov ${i}`,
        author: [{ family: "A", given: "B" }],
      })),
    );
    const plan = planImport({
      format: "csl-json",
      text,
      today: "2026-12-11",
      existing: [],
      newId: crypto.randomUUID.bind(crypto),
    });
    expect(plan.ok && plan.added.length).toBe(500);
  });

  it("the import body takes the longest text in the most bytes a UTF-16 unit can cost", () => {
    const upload = ROUTES.find((route) => route.id === "student.work-sources.import.post")!;
    const download = ROUTES.find((route) => route.id === "student.work-sources.export.get")!;
    expect(upload.request.maxBodyBytes).toBe(BIBLIOGRAPHY_BODY_MAX_BYTES);
    // Every unit of an exported text costs at most 3 bytes in the JSON body: a BMP character in
    // UTF-8 (U+2028 is not escaped by JSON.stringify), an escape of JSON 2, a surrogate pair 4 for 2.
    for (const unit of ["a", "ž", "€", "\u2028", '"', "\\", "\n", "𝐀"]) {
      const bytes = Buffer.byteLength(JSON.stringify(unit)) - 2;
      expect(bytes / unit.length, JSON.stringify(unit)).toBeLessThanOrEqual(3);
    }
    for (const format of BIBLIOGRAPHY_FORMATS) {
      const envelope = Buffer.byteLength(JSON.stringify({ format, text: "" }));
      expect(envelope + 3 * BIBLIOGRAPHY_TEXT_MAX).toBeLessThanOrEqual(BIBLIOGRAPHY_BODY_MAX_BYTES);
    }
    // The export refuses what the import would not take (413), so the two texts share one limit.
    expect(JSON.stringify(download.errors)).toContain("body_too_large");
  });
});
