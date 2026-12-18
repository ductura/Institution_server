// The formats of a drawing (PRILOG-CRTEZ-VERZIJE-SRV) and the check of the
// bytes against them. The format is never taken from the client, neither from
// its media type nor from the extension of the file name: drawingFormatOf
// reads the bytes, and the name must then end in that format's extension, so
// a download is never named for another format than it holds.
//
// - DWG: the version tag "AC1001" to "AC1032" at offset 0. The file is stored
//   exactly as uploaded and never read further, edited or converted.
// - DXF: the binary sentinel, or the ASCII form: pairs of a group code line
//   and a value line, comments (999) first, then "0 SECTION", ending "0 EOF".
// - PDF: starts with "%PDF-" (the research attachments' check).
// - PNG: the PNG signature followed by the IHDR chunk; the HTTP layer also
//   reads its dimensions (server/http/attachments/image.ts).
// - SVG: UTF-8 text whose root element is <svg>, refused when it can run code
//   or reach outside itself (see svgIsInert).
//
// A display image is an SVG, PDF or PNG a browser can show; a DWG or DXF is
// only ever downloaded.

import { isUtf8, startsWith } from "../research-attachments/index.ts";

export const DRAWING_FORMATS = ["dwg", "dxf", "svg", "pdf", "png"] as const;
export type DrawingFormat = (typeof DRAWING_FORMATS)[number];
export const DRAWING_DISPLAY_FORMATS = ["svg", "pdf", "png"] as const;
export type DrawingDisplayFormat = (typeof DRAWING_DISPLAY_FORMATS)[number];

/** The media type the server answers for each format; never the one the client sent. */
export const DRAWING_MEDIA_TYPES: Readonly<Record<DrawingFormat, string>> = {
  dwg: "image/vnd.dwg",
  dxf: "image/vnd.dxf",
  svg: "image/svg+xml",
  pdf: "application/pdf",
  png: "image/png",
};

/** At most 10 MiB per drawing file (the database holds the same bound). */
export const DRAWING_MAX_BYTES = 10 * 1024 * 1024;
/** At most 5 MiB per display image. */
export const DRAWING_DISPLAY_MAX_BYTES = 5 * 1024 * 1024;
/** At most 50 drawings per work. */
export const DRAWING_MAX_DRAWINGS = 50;
/** At most 100 versions per drawing. */
export const DRAWING_MAX_VERSIONS = 100;
/** At most 500 MiB of drawing files and display images per work together. */
export const DRAWING_MAX_TOTAL_BYTES = 500 * 1024 * 1024;

export function isDrawingFormat(value: unknown): value is DrawingFormat {
  return typeof value === "string" && (DRAWING_FORMATS as readonly string[]).includes(value);
}

export function isDrawingDisplayFormat(value: unknown): value is DrawingDisplayFormat {
  return (
    typeof value === "string" && (DRAWING_DISPLAY_FORMATS as readonly string[]).includes(value)
  );
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const IHDR = [0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52];
const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d];
const BINARY_DXF = [...Buffer.from("AutoCAD Binary DXF\r\n\x1a\x00", "latin1")];
const DWG_VERSION = /^AC10(?:0[1-9]|[12][0-9]|3[0-2])$/u;
/** A DWG file is never this small: its header alone is longer. */
const DWG_MIN_BYTES = 128;

function isDwg(bytes: Uint8Array): boolean {
  if (bytes.length < DWG_MIN_BYTES) return false;
  return DWG_VERSION.test(Buffer.from(bytes.subarray(0, 6)).toString("latin1"));
}

function isAsciiDxf(bytes: Uint8Array): boolean {
  if (bytes.includes(0)) return false;
  const lines = Buffer.from(bytes).toString("latin1").split(/\r?\n/u);
  while (lines.length > 0 && lines.at(-1)!.trim() === "") lines.pop();
  if (lines.length < 4 || lines.length % 2 !== 0) return false;
  let first: number | undefined;
  for (let index = 0; index < lines.length; index += 2) {
    const code = lines[index]!.trim();
    if (!/^-?\d{1,4}$/u.test(code)) return false;
    if (first === undefined && Number(code) !== 999) first = index;
  }
  if (first === undefined) return false;
  const pair = (index: number): string =>
    `${Number(lines[index]!.trim())} ${lines[index + 1]!.trim()}`;
  return pair(first) === "0 SECTION" && pair(lines.length - 2) === "0 EOF";
}

/** Elements that run code, embed another document or change attributes over time. */
const ACTIVE_ELEMENT =
  /<\s*(?:[a-z0-9_.-]+:)?(?:script|foreignobject|iframe|frame|embed|object|applet|meta|link|base|handler|listener|set|animate|animatemotion|animatetransform|animatecolor)\b/iu;
/** Any attribute named on…: an event handler. */
const EVENT_ATTRIBUTE = /[\s"'/](?:[a-z0-9_.-]+:)?on[a-z]+\s*=/iu;
const HREF = /[\s"'](?:[a-z0-9_.-]+:)?href\s*=\s*(?:"([^"]*)"|'([^']*)')/giu;
const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"\s]*))/giu;
/** An embedded raster image (scheme, media type, Base64): the only data URL allowed. */
const INLINE_IMAGE = /^([a-z]+):image\/(?:png|jpeg|gif);base64,[A-Za-z0-9+/=\s]*$/u;

function isLocalReference(value: string): boolean {
  return /^#[A-Za-z_][\w.:-]*$/u.test(value) || INLINE_IMAGE.exec(value)?.[1] === "data";
}

/**
 * Whether the SVG text can only draw: no DOCTYPE or entity (no external or
 * recursive entity), no processing instruction but the XML declaration, no
 * script, event handler, embedded document or animation, no javascript: or
 * vbscript: anywhere, no CSS @import or legacy script hook (-moz-binding,
 * behavior, expression()), and every link (href, xlink:href, CSS
 * url()) either a fragment of the same document or an embedded PNG, JPEG or
 * GIF. Stricter than needed for an <img>, so the same bytes are inert however
 * the browser is given them.
 */
export function svgIsInert(text: string): boolean {
  const lower = text.replace(/^\uFEFF/u, "").toLowerCase();
  if (lower.includes("<!doctype") || lower.includes("<!entity")) return false;
  const instructions = [...lower.matchAll(/<\?/gu)].map((match) => match.index);
  if (
    instructions.length > 1 ||
    (instructions.length === 1 && !(instructions[0] === 0 && /^<\?xml\s/u.test(lower)))
  ) {
    return false;
  }
  if (ACTIVE_ELEMENT.test(text) || EVENT_ATTRIBUTE.test(text)) return false;
  if (/(?:java|vb)script\s*:|@import|-moz-binding|behavior\s*:|expression\s*\(/iu.test(text))
    return false;
  for (const match of text.matchAll(HREF)) {
    if (!isLocalReference((match[1] ?? match[2] ?? "").trim())) return false;
  }
  for (const match of text.matchAll(CSS_URL)) {
    if (!isLocalReference((match[1] ?? match[2] ?? match[3] ?? "").trim())) return false;
  }
  return true;
}

/** The text after an optional BOM, XML declaration, comments and white space starts with the <svg> root element. */
function hasSvgRoot(text: string): boolean {
  let rest = text.replace(/^\uFEFF/u, "");
  rest = rest.replace(/^\s*<\?xml\s[^>]*\?>/u, "");
  for (;;) {
    const trimmed = rest.trimStart();
    if (!trimmed.startsWith("<!--")) {
      rest = trimmed;
      break;
    }
    const end = trimmed.indexOf("-->", 4);
    if (end < 0) return false;
    rest = trimmed.slice(end + 3);
  }
  return (
    /^<svg[\s>/]/u.test(rest) && /<\/svg\s*>\s*$/u.test(rest.replace(/<!--[\s\S]*?-->\s*$/u, ""))
  );
}

function isSvg(bytes: Uint8Array): boolean {
  if (!isUtf8(bytes)) return false;
  const text = Buffer.from(bytes).toString("utf8");
  return hasSvgRoot(text) && svgIsInert(text);
}

/** The format the bytes are, or undefined when they are none of the five (or an SVG that is not inert). */
export function drawingFormatOf(bytes: Uint8Array): DrawingFormat | undefined {
  if (bytes.length === 0) return undefined;
  if (startsWith(bytes, PNG_SIGNATURE)) {
    return bytes.length >= 24 && startsWith(bytes.subarray(8), IHDR) ? "png" : undefined;
  }
  if (startsWith(bytes, PDF)) return "pdf";
  if (isDwg(bytes)) return "dwg";
  if (startsWith(bytes, BINARY_DXF)) return "dxf";
  if (isSvg(bytes)) return "svg";
  if (isAsciiDxf(bytes)) return "dxf";
  return undefined;
}

/** The lower-case extension of a file name, or "" for none. */
export function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot <= 0 || dot === fileName.length - 1 ? "" : fileName.slice(dot + 1).toLowerCase();
}
