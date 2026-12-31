// OC-343 (docs/contracts/document-schema-v5.md §2.7.1): the right of use of a picture.
import { describe, expect, it } from "vitest";

import { validateDocumentV4, validateDocumentV5 } from "./validate-v4.ts";

const image = (more: object) => ({
  type: "image",
  id: "00000000-0000-4000-8000-000000000001",
  widthPercent: 50,
  align: "center",
  landscape: false,
  ...more,
});
const doc = (schemaVersion: number, more: object) => ({
  schemaVersion,
  sources: [],
  nodes: [image(more)],
});
const codes = (result: { ok: boolean; errors?: readonly { code: string }[] }) =>
  result.ok ? [] : result.errors!.map((error) => error.code);

describe("usageRight of an image", () => {
  it.each(["own", "licence", "permission", "publicDomain"])("accepts %s and keeps it", (right) => {
    const result = validateDocumentV5(doc(5, { usageRight: right }));
    expect(result.ok && result.doc.nodes[0]).toMatchObject({ usageRight: right });
  });

  it.each(["cc-by", "", null, 1, ["own"]])("refuses %j", (usageRight) => {
    expect(codes(validateDocumentV5(doc(5, { usageRight })))).toEqual([
      "IMAGE_USAGE_RIGHT_INVALID",
    ]);
  });

  it("is not a field of v4", () => {
    expect(codes(validateDocumentV4(doc(4, { usageRight: "own" })))).toEqual(["UNKNOWN_FIELD"]);
  });
});

describe("license of an image", () => {
  it("accepts a text of up to 100 characters and keeps it", () => {
    for (const license of ["CC BY 4.0", "č".repeat(100)]) {
      const result = validateDocumentV5(doc(5, { license }));
      expect(result.ok && result.doc.nodes[0]).toMatchObject({ license });
    }
  });

  it.each(["", " CC0", "CC0 ", "a".repeat(101), "a\u0000b", "a\u202eb", null, 1])(
    "refuses %j",
    (license) => {
      expect(codes(validateDocumentV5(doc(5, { license })))).toEqual(["IMAGE_LICENSE_INVALID"]);
    },
  );

  it("is not a field of v4", () => {
    expect(codes(validateDocumentV4(doc(4, { license: "CC0" })))).toEqual(["UNKNOWN_FIELD"]);
  });
});
