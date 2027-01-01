import { describe, expect, it } from "vitest";
import { validateDocumentV4, validateDocumentV5 } from "./validate-v4.ts";

const ID = "11111111-1111-4111-8111-000000000001";
const doc = (extras: object, schemaVersion = 5) => ({
  schemaVersion,
  sources: [],
  nodes: [
    {
      type: "codeBlock",
      id: ID,
      children: [{ type: "text", text: "a\nb\nc", marks: [] }],
      ...extras,
    },
  ],
});
const codes = (extras: object) => {
  const outcome = validateDocumentV5(doc(extras));
  return outcome.ok ? [] : outcome.errors.map((error) => error.code);
};

describe("code block of v5: highlightLines, origin and role", () => {
  it("accepts the fields and keeps them", () => {
    const extras = {
      highlightLines: [
        { from: 1, to: 2 },
        { from: 3, to: 3 },
      ],
      origin: { fileName: "zbroj.py", fromLine: 10, toLine: 12 },
      role: "before",
    };
    const outcome = validateDocumentV5(doc(extras));
    expect(outcome.ok && outcome.doc.nodes[0]).toMatchObject(extras);
  });

  it("accepts an origin without a file name", () => {
    expect(codes({ origin: { fromLine: 1, toLine: 1 } })).toEqual([]);
  });

  it.each([
    ["empty", []],
    ["line zero", [{ from: 0, to: 1 }]],
    ["reversed", [{ from: 2, to: 1 }]],
    [
      "overlapping",
      [
        { from: 1, to: 2 },
        { from: 2, to: 3 },
      ],
    ],
    ["past the last line", [{ from: 3, to: 4 }]],
    ["more fields", [{ from: 1, to: 1, note: "x" }]],
    ["too many", Array.from({ length: 51 }, () => ({ from: 1, to: 1 }))],
  ])("refuses highlighted lines: %s", (_name, highlightLines) => {
    expect(codes({ highlightLines })).toEqual(["CODE_HIGHLIGHT_INVALID"]);
  });

  it.each([
    ["a path", { fileName: "src/a.py", fromLine: 1, toLine: 1 }],
    ["a Windows path", { fileName: "C:\\a.py", fromLine: 1, toLine: 1 }],
    ["an empty name", { fileName: "", fromLine: 1, toLine: 1 }],
    ["reversed", { fromLine: 2, toLine: 1 }],
    ["without toLine", { fromLine: 1 }],
    ["more fields", { fromLine: 1, toLine: 1, url: "x" }],
  ])("refuses an origin with %s", (_name, origin) => {
    expect(codes({ origin })).toEqual(["CODE_ORIGIN_INVALID"]);
  });

  it("refuses another role", () => {
    expect(codes({ role: "input" })).toEqual(["CODE_ROLE_INVALID"]);
  });

  it("is not part of v4", () => {
    const outcome = validateDocumentV4(doc({ role: "output" }, 4));
    expect(outcome.ok).toBe(false);
  });
});
