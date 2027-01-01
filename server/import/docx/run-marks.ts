// The line under a run, its colour, marker, small capitals and letter spacing of a DOCX run as
// marks of document v5 (ED-POB-113-SRV, ED-POB-114-SRV, ED-POB-116-SRV;
// docs/contracts/document-schema-v5.md §3), the reverse of the export (docx.ts, docx-format.ts).
// Only what the run itself sets is taken, as with bold. What has no mark of its own is left out
// here and counted by formatting.ts.
import {
  DOCUMENT_COLORS,
  DOCUMENT_COLOR_HEX,
  LETTER_SPACING_BOUNDS,
  UNDERLINE_STYLES,
  type DocumentColor,
  type MarkV5,
} from "../../domain/index.ts";

import { childW, toggle, valOf, W_NS } from "./convert.ts";
import { attributeOf, type XmlElement } from "./xml.ts";

/**
 * The markers of Word by name, as the readable fill of the same hue: the names stand for full and
 * dark colours on which black text is hard to read. `black` and `white` have no such hue.
 */
const WORD_MARKERS: ReadonlyMap<string, DocumentColor> = new Map([
  ["yellow", "yellow"],
  ["green", "green"],
  ["cyan", "lightBlue"],
  ["magenta", "pink"],
  ["blue", "blue"],
  ["red", "red"],
  ["darkBlue", "blue"],
  ["darkCyan", "teal"],
  ["darkGreen", "green"],
  ["darkMagenta", "purple"],
  ["darkRed", "red"],
  ["darkYellow", "gold"],
  ["darkGray", "grey"],
  ["lightGray", "grey"],
]);

const HEX = /^[0-9a-f]{6}$/u;
const WHOLE_NUMBER = /^-?[0-9]{1,4}$/u;
const hexOf = (value: string | undefined): string | undefined => {
  const hex = value?.toLowerCase();
  return hex !== undefined && HEX.test(hex) ? `#${hex}` : undefined;
};

/**
 * Whether black text has a contrast of at least 3 : 1 on this colour. Every marker of the editor
 * does; on a darker one Word itself turns automatic text white, which the document cannot keep.
 */
function takesBlackText(hex: string): boolean {
  const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((at) => {
    const part = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return (0.2126 * red + 0.7152 * green + 0.0722 * blue + 0.05) / 0.05 >= 3;
}

/** The lines of the document by their names in Word (docx-format.ts); Word has more, not kept. */
const UNDERLINES: ReadonlyMap<string, (typeof UNDERLINE_STYLES)[number]> = new Map([
  ["single", "single"],
  ["double", "double"],
  ["dotted", "dotted"],
  ["dash", "dashed"],
  ["wave", "wavy"],
]);

/** A line other than the plain one: a single line without a named colour is `underline`. */
function underlineStyleOf(rPr: XmlElement): MarkV5 | undefined {
  const u = childW(rPr, "u");
  const style = u === undefined ? undefined : UNDERLINES.get(valOf(u) ?? "single");
  if (u === undefined || style === undefined) return undefined;
  const hex = hexOf(attributeOf(u, W_NS, "color"));
  const color = DOCUMENT_COLORS.find((one) => DOCUMENT_COLOR_HEX[one].text === hex);
  if (color !== undefined) return { type: "underlineStyle", style, color };
  return style === "single" ? undefined : { type: "underlineStyle", style };
}

/** The fill behind the text. A marker of Word hides the shading under it, `none` does not. */
function markerOf(rPr: XmlElement): string | undefined {
  const named = valOf(childW(rPr, "highlight"));
  if (named !== undefined && named !== "none") {
    const color = WORD_MARKERS.get(named);
    return color === undefined ? undefined : DOCUMENT_COLOR_HEX[color].fill;
  }
  const shading = childW(rPr, "shd");
  if (shading === undefined || valOf(shading) !== "clear") return undefined;
  const fill = hexOf(attributeOf(shading, W_NS, "fill"));
  if (fill === undefined || fill === "#ffffff") return undefined;
  return takesBlackText(fill) ? fill : undefined;
}

/** The marks the run sets itself. Another text colour than the document's own is not approximated. */
export function runMarksOf(rPr: XmlElement): MarkV5[] {
  const marks: MarkV5[] = [];
  const underline = underlineStyleOf(rPr);
  if (underline !== undefined) marks.push(underline);
  // Word shows all capitals where both are set.
  if (toggle(childW(rPr, "smallCaps")) && !toggle(childW(rPr, "caps"))) marks.push("smallCaps");
  const hex = hexOf(valOf(childW(rPr, "color")));
  const color = DOCUMENT_COLORS.find((one) => DOCUMENT_COLOR_HEX[one].text === hex);
  if (color !== undefined) marks.push({ type: "textColor", color });
  const spacing = valOf(childW(rPr, "spacing"));
  const twips = spacing !== undefined && WHOLE_NUMBER.test(spacing) ? Number(spacing) : 0;
  if (twips !== 0 && twips >= LETTER_SPACING_BOUNDS.min && twips <= LETTER_SPACING_BOUNDS.max)
    marks.push({ type: "letterSpacing", twips });
  const marker = markerOf(rPr);
  if (marker !== undefined) marks.push({ color: marker, type: "highlight" });
  return marks;
}
