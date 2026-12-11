// SRV-LIT-UVOZ: the closed sets of the contract (server/contracts/routes/student-sources.ts, which
// takes nothing from the server) equal the ones of server/domain/bibliography-import. A cross-area
// test, as tests/contracts/evidence-domain.test.ts.
import { describe, expect, it } from "vitest";

import {
  BIBLIOGRAPHY_FORMATS,
  BIBLIOGRAPHY_REJECTIONS,
  BIBLIOGRAPHY_TEXT_MAX,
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
});
