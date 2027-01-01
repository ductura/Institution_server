// ED-POB-161-SRV: the contract of the PDF for printing and the reader of its query agree. A
// cross-area test (docs/server-map.md §2): contracts may not import downloads.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import type { TObject, TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";

import { ROUTES } from "../../server/contracts/index.ts";
import { PRINT_PAGES_PATTERN, printOptionsOf } from "../../server/downloads/index.ts";

const route = ROUTES.find(({ id }) => id === "work.export-pdf-print.get")!;
const query = route.request.query as TObject;
const body = route.responses[0]!.body as TSchema;
type Answer = { pdfBase64: string; outputSha256: string; mark: string | null };
const vectors = JSON.parse(
  readFileSync(
    new URL("../../server/contracts/vectors/work.export-pdf-print.get.json", import.meta.url),
    "utf8",
  ),
).vectors as { kind: string; request: { query: object }; response: { body: Answer } }[];
const answers = vectors.filter(({ kind }) => kind === "success").map((v) => v.response.body);

describe("work.export-pdf-print.get", () => {
  it("takes the queries the reader takes and refuses the ones it refuses", () => {
    expect(query.properties["pages"]!["pattern"]).toBe(PRINT_PAGES_PATTERN);
    for (const [asked, taken] of [
      [{}, true],
      [{ mark: "draft", pages: "2-5,8", pagesPerSheet: "2", comments: "true" }, true],
      [{ mark: "final" }, false],
      [{ pages: "0" }, false],
      [{ pages: "1," }, false],
      [{ pagesPerSheet: "4" }, false],
      [{ comments: "yes" }, false],
    ] as const) {
      expect(Value.Check(query, asked), JSON.stringify(asked)).toBe(taken);
      expect(printOptionsOf(new URLSearchParams(asked)) !== "invalid").toBe(taken);
    }
    const longest = Array(50).fill("1000-9999").join(",");
    expect(Value.Check(query, { pages: longest })).toBe(true);
    expect(printOptionsOf(new URLSearchParams({ pages: longest }))).not.toBe("invalid");
  });

  it("answers with a plain PDF: no report hash, no PDF/A, a mark or its absence", () => {
    expect(answers.map(({ mark }) => mark)).toEqual(["draft", null]);
    for (const answer of answers) {
      expect(Value.Check(body, answer)).toBe(true);
      const sha = createHash("sha256").update(Buffer.from(answer.pdfBase64, "base64"));
      expect(answer.outputSha256).toBe(sha.digest("hex"));
      for (const wrong of [
        { format: "pdfa-2u" },
        { reportHash: "a".repeat(64) },
        { mark: "NACRT" },
        { documentPages: 0 },
        { pageCount: 0 },
      ])
        expect(Value.Check(body, { ...answer, ...wrong }), JSON.stringify(wrong)).toBe(false);
      const { mark, ...unmarked } = answer;
      expect(Value.Check(body, unmarked), String(mark)).toBe(false);
    }
  });
});
