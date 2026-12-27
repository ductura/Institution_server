// Where a word wider than its line is broken: after the same characters as when every part was
// measured whole, in the font of the work. Every text is invented.
import { readFileSync } from "node:fs";

import fontkit from "@cantoo/fontkit";
import { PDFDocument, type PDFFont } from "@cantoo/pdf-lib";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { V5_RELEASE_BODY } from "../../../../test-support/v5-release/index.ts";

import { DOCUMENT_FONT_BASE64 } from "./document-font.ts";
import { type Piece, wrap } from "./render.ts";

let font: PDFFont;
beforeEach(async () => {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  font = await pdf.embedFont(Buffer.from(DOCUMENT_FONT_BASE64, "base64"), { subset: true });
});

const RAISED = 0.65;
const measured = (piece: Piece, text: string, size: number) =>
  font.widthOfTextAtSize(text, piece.raised ? size * RAISED : size);

/** The parts of one word, each measured whole again with every character. */
function partsOf(word: readonly Piece[], size: number, width: number): Piece[][] {
  if (word.reduce((sum, piece) => sum + measured(piece, piece.text, size), 0) <= width)
    return [[...word]];
  const out: Piece[][] = [[]];
  let used = 0;
  for (const piece of word) {
    let part = "";
    for (const ch of piece.text) {
      const begun = part !== "" || out.at(-1)!.length > 0;
      if (begun && used + measured(piece, part + ch, size) > width) {
        if (part !== "") out.at(-1)!.push({ ...piece, text: part });
        out.push([]);
        part = "";
        used = 0;
      }
      part += ch;
    }
    out.at(-1)!.push({ ...piece, text: part });
    used += measured(piece, part, size);
  }
  return out;
}

/**
 * Whether every line holds as much of the word as fits. Two whole measures a line tell it: the
 * line fits, and with the next character it does not. Only a single character may be too wide.
 */
function isFilled(text: string, lines: readonly Piece[][], size: number, width: number): boolean {
  const texts = lines.map((line) => line.map((piece) => piece.text).join(""));
  const fits = (part: string) => font.widthOfTextAtSize(part, size) <= width;
  return (
    texts.join("") === text &&
    lines.every((line) => line.length === 1 && Object.keys(line[0]!).join() === "text") &&
    texts.every((part, i) => {
      const [next] = texts[i + 1] ?? "";
      const alone = [...part].length === 1;
      return part !== "" && (alone || fits(part)) && (next === undefined || !fits(part + next));
    })
  );
}

/** Every word of every text in a JSON value. */
function wordsIn(value: unknown): string[] {
  if (typeof value === "string") return value.split(/\s+/u).filter((word) => word !== "");
  if (typeof value !== "object" || value === null) return [];
  return Object.values(value).flatMap(wordsIn);
}
const evidence = (name: string): unknown =>
  JSON.parse(
    readFileSync(new URL(`../../../evidence/fixtures/${name}.json`, import.meta.url), "utf8"),
  );

const SIZES = [7, 9.5, 11, 16];
const WIDTHS = [1, 12.5, 41.3, 120, 483.28];

describe("a word wider than its line", () => {
  it("is broken where it was, for every word of the example works", () => {
    const words = new Set(
      [JSON.parse(V5_RELEASE_BODY), evidence("golden-works"), evidence("studio-v5")].flatMap(
        wordsIn,
      ),
    );
    expect(words.size).toBeGreaterThan(50);
    let broken = 0;
    const wrong: unknown[] = [];
    for (const text of words)
      for (const size of SIZES)
        for (const width of WIDTHS) {
          const lines = wrap(font, [{ text }], size, width);
          if (!isFilled(text, lines, size, width)) wrong.push({ text, size, width });
          if (lines.length > 1) broken += 1;
        }
    expect(wrong).toEqual([]);
    expect(broken).toBeGreaterThan(100);
  });

  it("is broken where it was when a part ends exactly at the margin", () => {
    const text = "https://izmisljeno.invalid/čćđšž-ŽŠĐ/WiMl.".repeat(4);
    for (const size of SIZES)
      for (let to = 1; to < 60; to += 1) {
        const width = font.widthOfTextAtSize(text.slice(0, to), size);
        expect(wrap(font, [{ text }], size, width)).toEqual(partsOf([{ text }], size, width));
      }
  });

  it("is broken where it was across a note number and struck text", () => {
    const word: Piece[] = [
      { text: "prekriženo".repeat(3), struck: true },
      { text: "nastavak".repeat(3) },
      { text: "1234567890", raised: true },
      { text: "kraj".repeat(5) },
    ];
    for (const size of SIZES)
      for (const width of WIDTHS)
        expect(wrap(font, word, size, width)).toEqual(partsOf(word, size, width));
  });

  it("of 100 000 characters is measured a fixed number of times and kept whole", () => {
    const text = "i".repeat(100_000);
    const measure = vi.spyOn(font, "widthOfTextAtSize");
    const started = performance.now();
    const lines = wrap(font, [{ text }], 11, 480);
    expect(performance.now() - started).toBeLessThan(1000);
    // The word, its parts and the spare measures of a single character and of the space.
    const characters = measure.mock.calls.reduce((sum, [part]) => sum + part.length, 0);
    expect(characters).toBeLessThan(2 * text.length + 10);
    expect(lines.flatMap((line) => line.map((piece) => piece.text)).join("")).toBe(text);
  });
});
