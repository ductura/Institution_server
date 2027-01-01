import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { canonicalizeJcs, type JcsJsonValue } from "../forensics/index.ts";
import { textBlocksOf } from "./text-blocks.ts";
import { parseEditStepsV4, parseEditStepsV5 } from "./edit-step.ts";
import { isAllowedMultilineText } from "./forbidden.ts";
import { MAX_MUSIC_CAPTION_CODE_POINTS, MAX_MUSIC_SOURCE_CODE_POINTS } from "./schema.ts";
import { validateDocumentV4, validateDocumentV5 } from "./validate-v4.ts";

/**
 * The music block (document-schema-v5.md §2.28, class 124). The vectors are the
 * client's, byte for byte, so both sides read the same documents. Invented
 * notes and ids only.
 */
type Accepted = { name: string; value: JcsJsonValue; sha256: string };
type Refused = { name: string; value: unknown; errors: [path: string, code: string][] };
const VECTORS = JSON.parse(
  readFileSync(new URL("./music-v5.vectors.json", import.meta.url), "utf8"),
) as { documentsV5: Accepted[]; rejectedDocumentsV5: Refused[]; rejectedAsV4: Refused[] };

const ID = "11111111-1111-4111-8111-000000000001";
const MUSIC = { notation: "abc", source: "X:1\n\tK:C\r\nCDEF|", caption: "Ljestvica" };
const errorsOf = (outcome: ReturnType<typeof validateDocumentV5>) =>
  outcome.ok ? [] : outcome.errors.map(({ path, code }) => [path, code]);

describe("a music block in a document", () => {
  it.each(VECTORS.documentsV5)("$name: accepted with the same bytes", ({ value, sha256 }) => {
    const outcome = validateDocumentV5(value);
    expect(outcome.ok).toBe(true);
    const jcs = canonicalizeJcs((outcome as unknown as { doc: JcsJsonValue }).doc);
    expect(jcs).toBe(canonicalizeJcs(value));
    expect(createHash("sha256").update(jcs, "utf8").digest("hex")).toBe(sha256);
  });
  it.each(VECTORS.rejectedDocumentsV5)("$name: refused", ({ value, errors }) => {
    expect(errorsOf(validateDocumentV5(value))).toEqual(errors);
  });
  it.each(VECTORS.rejectedAsV4)("$name: refused", ({ value, errors }) => {
    expect(errorsOf(validateDocumentV4(value) as never)).toEqual(errors);
  });

  it("names every wrong field, and has no place in a box", () => {
    const wrong = { type: "music", id: ID, notation: "ABC", source: 1, caption: " a" };
    const document = (nodes: unknown[]) => ({ schemaVersion: 5, sources: [], nodes });
    expect(errorsOf(validateDocumentV5(document([wrong])))).toEqual([
      ["$.nodes[0].notation", "MUSIC_NOTATION_INVALID"],
      ["$.nodes[0].source", "MUSIC_SOURCE_INVALID"],
      ["$.nodes[0].caption", "MUSIC_CAPTION_INVALID"],
    ]);
    const inner = { type: "music", id: ID.replace(/1$/, "2"), ...MUSIC };
    const box = { type: "box", id: ID, kind: "example", children: [inner] };
    expect(validateDocumentV5(document([box])).ok).toBe(false);
  });

  it("is no text of the work", () => {
    const { value } = VECTORS.documentsV5[0]!;
    expect(JSON.stringify(textBlocksOf(value as never))).not.toContain("CDEF");
  });
});

describe("isAllowedMultilineText", () => {
  it("keeps the edges and refuses white space alone, other controls and one too many", () => {
    for (const text of [" a ", "\ta\n", "\r\na", "😀".repeat(3)])
      expect(isAllowedMultilineText(text, 3)).toBe(true);
    for (const text of ["", " ", "\n", "\u00a0\t", "a\u0000", "a\u000b", "\ud800", "abcd", null])
      expect(isAllowedMultilineText(text, 3)).toBe(false);
  });
});

describe("a music block in a step", () => {
  const insert = (node: unknown) => [
    { stepType: "replace", from: 1, to: 1, slice: { content: [node] } },
  ];
  const nested = (over: object = {}) => ({
    type: "music",
    attrs: { nodeId: null, ...MUSIC, ...over },
  });
  const flat = (over: object = {}) => ({ type: "music", nodeId: null, ...MUSIC, ...over });
  const without = (name: string) => {
    const attrs: Record<string, unknown> = { ...nested().attrs };
    delete attrs[name];
    return { type: "music", attrs };
  };

  it("is read in both spellings as the same step, with and without a caption", () => {
    const read = parseEditStepsV5(insert(nested()));
    expect(read.ok).toBe(true);
    expect(parseEditStepsV5(insert(flat()))).toEqual(read);
    expect(parseEditStepsV5(insert(without("caption"))).ok).toBe(true);
  });

  it("is refused with a wrong, a null or a missing field, and with content", () => {
    for (const over of [
      { notation: "lilypond" },
      { source: " " },
      { source: "a".repeat(MAX_MUSIC_SOURCE_CODE_POINTS + 1) },
      { caption: null },
      { caption: "a".repeat(MAX_MUSIC_CAPTION_CODE_POINTS + 1) },
      { caption: "a\nb" },
      { tempo: 120 },
    ]) {
      expect(parseEditStepsV5(insert(nested(over))).ok, JSON.stringify(over).slice(0, 60)).toBe(
        false,
      );
      expect(parseEditStepsV5(insert(flat(over))).ok).toBe(false);
    }
    for (const name of ["notation", "source"])
      expect(parseEditStepsV5(insert(without(name))).ok).toBe(false);
    const filled = { ...nested(), content: [{ type: "text", text: "a" }] };
    expect(parseEditStepsV5(insert(filled)).ok).toBe(false);
  });

  it("is an unknown node for the steps of v4", () => {
    for (const node of [nested(), flat()]) {
      const outcome = parseEditStepsV4(insert(node));
      expect(outcome).toMatchObject({ ok: false });
      expect(JSON.stringify(outcome)).toContain("invalid_node");
    }
  });
});
