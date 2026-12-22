// SLIKA-SVG-SRV: an uploaded SVG image is never kept as it came. It is read by
// the strict XML reader of the DOCX import (no DTD or entity is ever expanded,
// bounded depth and attributes, strict UTF-8) and written again from an
// allow-list: only drawing elements and presentation attributes survive, so
// nothing in the stored file can run or fetch. Gone are script, foreignObject,
// image, pattern, style sheets, animation (which can rewrite a link), event attributes
// (on*), every link that is not to an element of the same file (#id), every
// CSS url() that is not url(#id), every function but colours and transforms
// (image-set() and the like carry addresses in strings), quoted strings outside
// font-family, CSS escapes, comments, processing
// instructions, metadata and elements of other namespaces (editor data such
// as Inkscape's, which may name the author). Text is written escaped, so no
// markup of the input reaches the output.
//
// The input is at most SVG_MAX_BYTES and SVG_MAX_ELEMENTS elements; a DOCTYPE
// is refused, except the bare public SVG 1.0/1.1 DOCTYPE without an internal
// subset, which editors write and which is dropped. A `use` may only point to
// an element without a `use` of its own and there are at most SVG_MAX_USES of
// them. Every other way to draw one element many times is bounded too: pattern
// (whose tiles depend on geometry) is left out, and what a reader would draw,
// counting each reference (use, url(#id) in fill, stroke, clip-path, mask or a
// marker per vertex, a gradient's href) at the cost of what it names, is at
// most SVG_MAX_DRAWN; a reference cycle refuses the file.
// Refusals carry no part of the input. Sanitizing the output again gives the
// same bytes and removes nothing.
import { decodeStrictUtf8 } from "../../domain/index.ts";
import { readXml, type XmlElement } from "../docx/index.ts";

/** The largest SVG accepted, in bytes, before and after sanitizing. */
export const SVG_MAX_BYTES = 512 * 1024;
/** Elements in the input, counted before anything is dropped. */
export const SVG_MAX_ELEMENTS = 10_000;
/** `use` elements kept in the output. */
export const SVG_MAX_USES = 256;
/**
 * Elements a reader may have to draw, with every reference (use, url(#id) in a fill,
 * stroke, clip-path, mask or marker, a gradient's href) counted at the cost of what it
 * names, and a marker once per vertex of the shape that carries it.
 */
export const SVG_MAX_DRAWN = 100_000;
/** References followed inside one another before the file is refused. */
const MAX_REFERENCE_DEPTH = 256;
/** The longest side, in user units rounded up, recorded as the natural size. */
const MAX_SIDE = 20_000;
const LIMITS = { maxDepth: 64, maxAttributes: 64 } as const;

const SVG_NS = "http://www.w3.org/2000/svg";
const XLINK_NS = "http://www.w3.org/1999/xlink";
const XML_NS = "http://www.w3.org/XML/1998/namespace";

export type SvgSanitized = {
  /** The written file, UTF-8. */
  readonly bytes: Buffer;
  /** From width and height in px or user units, else from viewBox; null when neither says. */
  readonly pixelWidth: number | null;
  readonly pixelHeight: number | null;
  /** Elements, attributes and style declarations left out, and a dropped DOCTYPE. */
  readonly removedParts: number;
};

const ELEMENTS = new Set([
  "svg",
  "g",
  "defs",
  "symbol",
  "use",
  "title",
  "desc",
  "path",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "text",
  "tspan",
  "textPath",
  "linearGradient",
  "radialGradient",
  "stop",
  "clipPath",
  "mask",
  "marker",
]);
/** Elements whose text is drawn or read; text elsewhere is only layout space. */
const TEXT_ELEMENTS = new Set(["text", "tspan", "textPath", "title", "desc"]);
/** What the author wrote about the picture, never drawn. */
const DESCRIPTIONS = new Set(["title", "desc"]);
/** A link is dropped, its drawing kept. */
const UNWRAPPED = new Set(["a"]);
/** Elements that may point to another element of the same file. */
const HREF_ELEMENTS = new Set(["use", "linearGradient", "radialGradient", "textPath"]);

/** Presentation properties, allowed as attributes and as declarations in style. */
const PRESENTATION = new Set([
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-opacity",
  "opacity",
  "color",
  "display",
  "visibility",
  "clip-path",
  "clip-rule",
  "mask",
  "marker-start",
  "marker-mid",
  "marker-end",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "font-variant",
  "text-anchor",
  "dominant-baseline",
  "alignment-baseline",
  "baseline-shift",
  "letter-spacing",
  "word-spacing",
  "text-decoration",
  "stop-color",
  "stop-opacity",
  "paint-order",
  "vector-effect",
  "shape-rendering",
  "text-rendering",
]);
/** Geometry and structure attributes, without a namespace. */
const GEOMETRY = new Set([
  "x",
  "y",
  "x1",
  "y1",
  "x2",
  "y2",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "fx",
  "fy",
  "fr",
  "dx",
  "dy",
  "width",
  "height",
  "d",
  "points",
  "pathLength",
  "transform",
  "viewBox",
  "preserveAspectRatio",
  "offset",
  "gradientUnits",
  "gradientTransform",
  "spreadMethod",
  "clipPathUnits",
  "maskUnits",
  "maskContentUnits",
  "markerWidth",
  "markerHeight",
  "markerUnits",
  "refX",
  "refY",
  "orient",
  "rotate",
  "textLength",
  "lengthAdjust",
  "startOffset",
]);

const ID = /^[A-Za-z_][A-Za-z0-9_.:-]{0,255}$/u;
const LOCAL_REF = /^#[A-Za-z_][A-Za-z0-9_.:-]{0,255}$/u;
const LOCAL_URL = /url\(\s*(["']?)#[A-Za-z_][A-Za-z0-9_.:-]{0,255}\1\s*\)/giu;
/** What may not stand in a value once the local url(#id) are taken out. */
const UNSAFE_VALUE = /url\s*\(|[\\<>@]|\/\*|expression\s*\(|javascript|vbscript|data\s*:/iu;
/**
 * The public DOCTYPE editors write: no internal subset, so nothing to expand. Sticky and
 * read only where the prologue ends, so it is linear in the input (no nested repeats).
 */
const PLAIN_DOCTYPE =
  /<!DOCTYPE[ \t\r\n]+svg(?:[ \t\r\n]+PUBLIC[ \t\r\n]+"[^"<>[\]]*"[ \t\r\n]+"[^"<>[\]]*")?[ \t\r\n]*>/uy;
/** A length in px or user units, read after trimming, so no two repeats compete for spaces. */
const NUMBER = /^(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?(?:px)?$/iu;
const XML_SPACE = new Set([" ", "\t", "\r", "\n"]);

/** Where the prologue (spaces, the XML declaration, comments) ends; one pass, no regex. */
function prologueEnd(text: string): number {
  let at = 0;
  const skipSpace = () => {
    while (at < text.length && XML_SPACE.has(text[at]!)) at += 1;
  };
  skipSpace();
  if (text.startsWith("<?xml", at)) {
    const end = text.indexOf("?>", at);
    if (end === -1) return at;
    at = end + 2;
  }
  for (;;) {
    skipSpace();
    if (!text.startsWith("<!--", at)) return at;
    const end = text.indexOf("-->", at + 4);
    if (end === -1) return at;
    at = end + 3;
  }
}

type Out = {
  readonly name: string;
  readonly attributes: [string, string][];
  readonly children: (Out | string)[];
  /** The element was a `use`. */
  readonly use: boolean;
};

class TooLarge extends Error {}

const MARKER_PROPERTIES = new Set(["marker-start", "marker-mid", "marker-end"]);
/** The shapes a marker is drawn on, once per vertex. */
const MARKED = new Set(["path", "line", "polyline", "polygon"]);

/**
 * marker-start, marker-mid and marker-end are inherited (SVG 1.1 and SVG 2): on a
 * g, the root svg or a use they put a marker on every vertex of every shape below
 * or referenced, which the drawing bound, counting vertices only where the
 * property is written, would not see (sigurnosni-nalazi#128). They are kept only
 * on the shapes that draw markers, where verticesOf counts them, and dropped
 * from every other element, as an attribute and in its style.
 */
const markerAllowed = (property: string, element: string): boolean =>
  !MARKER_PROPERTIES.has(property) || MARKED.has(element);
const URL_ID = /url\(\s*["']?#([A-Za-z_][A-Za-z0-9_.:-]{0,255})/gu;
const NUMBER_TOKEN = /[0-9]+(?:\.[0-9]*)?|\.[0-9]+/gu;

/** The ids a node names, each with whether it names a marker. */
function referencesOf(node: Out): { id: string; marker: boolean }[] {
  const found: { id: string; marker: boolean }[] = [];
  const urls = (value: string, marker: boolean) => {
    for (const match of value.matchAll(URL_ID)) found.push({ id: match[1]!, marker });
  };
  for (const [name, value] of node.attributes) {
    if (name === "href") found.push({ id: value.slice(1), marker: false });
    else if (name === "style") {
      for (const declaration of value.split(";")) {
        const colon = declaration.indexOf(":");
        urls(declaration.slice(colon + 1), MARKER_PROPERTIES.has(declaration.slice(0, colon)));
      }
    } else urls(value, MARKER_PROPERTIES.has(name));
  }
  return found;
}

/** Any letter of a path: a command, or the exponent of a number (counted too, to stay above). */
const PATH_LETTER = /[A-Za-z]/gu;

/**
 * An upper bound on the vertices of a shape, each of which may carry a marker. In
 * `points` a vertex takes two numbers. In a path a segment takes at least one number
 * (h and v take one) or none at all (z and Z close the subpath and still make a
 * vertex), so a path has at most one vertex per number plus one per letter.
 */
function verticesOf(node: Out): number {
  if (!MARKED.has(node.name)) return 0;
  if (node.name === "line") return 2;
  const attribute = node.name === "path" ? "d" : "points";
  const geometry = node.attributes.find(([name]) => name === attribute)?.[1] ?? "";
  const numbers = geometry.match(NUMBER_TOKEN)?.length ?? 0;
  if (node.name !== "path") return Math.ceil(numbers / 2) + 1;
  return numbers + (geometry.match(PATH_LETTER)?.length ?? 0) + 1;
}

/**
 * The only CSS or SVG functions a kept value may call once its url(#id) are taken out:
 * colours and transforms. Everything else is refused by name, not by a list of what is
 * known to fetch, so image(), image-set(), cross-fade(), src() and whatever a reader
 * adds later never carry an address out of the file.
 */
const SAFE_FUNCTIONS = new Set([
  "rgb",
  "rgba",
  "hsl",
  "hsla",
  "matrix",
  "translate",
  "scale",
  "rotate",
  "skewx",
  "skewy",
]);
const FUNCTION_NAME_CHAR = /[A-Za-z-]/u;
/** Only font-family names may be quoted; a quoted string elsewhere can be an address. */
const QUOTED_PROPERTIES = new Set(["font-family"]);

/** Every "(" opens a function from SAFE_FUNCTIONS; each character is looked at at most twice. */
function callsOnlySafeFunctions(value: string): boolean {
  let from = 0;
  for (let at = value.indexOf("("); at !== -1; at = value.indexOf("(", at + 1)) {
    let end = at;
    while (end > from && XML_SPACE.has(value[end - 1]!)) end -= 1;
    let start = end;
    while (start > from && FUNCTION_NAME_CHAR.test(value[start - 1]!)) start -= 1;
    if (!SAFE_FUNCTIONS.has(value.slice(start, end).toLowerCase())) return false;
    from = at + 1;
  }
  return true;
}

/** A value of `property` that names nothing outside the file and calls nothing else. */
function safeValue(value: string, property: string): boolean {
  const rest = value.replace(LOCAL_URL, "");
  return (
    !UNSAFE_VALUE.test(rest) &&
    callsOnlySafeFunctions(rest) &&
    (QUOTED_PROPERTIES.has(property) || !/["']/u.test(rest))
  );
}

/**
 * The kept declarations of a style attribute of `element`, and how many were
 * dropped. A marker property is kept only on a shape that draws markers (MARKED).
 */
function cleanStyle(value: string, element: string): { kept: string; removed: number } {
  const kept: string[] = [];
  let removed = 0;
  for (const declaration of value.split(";")) {
    if (declaration.trim() === "") continue;
    const colon = declaration.indexOf(":");
    const property = colon === -1 ? "" : declaration.slice(0, colon).trim().toLowerCase();
    const propertyValue = colon === -1 ? "" : declaration.slice(colon + 1).trim();
    if (
      PRESENTATION.has(property) &&
      propertyValue !== "" &&
      markerAllowed(property, element) &&
      safeValue(propertyValue, property)
    ) {
      kept.push(`${property}:${propertyValue}`);
    } else removed += 1;
  }
  return { kept: kept.join(";"), removed };
}

const escapeText = (text: string): string =>
  text.replace(/[&<>\r]/gu, (c) =>
    c === "\r" ? "&#13;" : `&${{ "&": "amp", "<": "lt", ">": "gt" }[c]};`,
  );
const escapeAttribute = (text: string): string =>
  text.replace(/[&<>"\t\n\r]/gu, (c) => `&#${c.charCodeAt(0)};`);

function serialize(node: Out, root: boolean): string {
  const attributes = (root ? [["xmlns", SVG_NS] as [string, string]] : [])
    .concat(node.attributes)
    .map(([name, value]) => ` ${name}="${escapeAttribute(value)}"`)
    .join("");
  if (node.children.length === 0) return `<${node.name}${attributes}/>`;
  const inner = node.children
    .map((child) => (typeof child === "string" ? escapeText(child) : serialize(child, false)))
    .join("");
  return `<${node.name}${attributes}>${inner}</${node.name}>`;
}

function sizeOf(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (!NUMBER.test(trimmed)) return undefined;
  const size = Number(trimmed.replace(/px$/iu, ""));
  return Number.isFinite(size) && size > 0 ? size : undefined;
}

/** The natural size: width and height when both are lengths, else the viewBox. */
function dimensionsOf(root: Out): [number, number] | null {
  const attribute = (name: string) => root.attributes.find(([n]) => n === name)?.[1];
  let width = sizeOf(attribute("width"));
  let height = sizeOf(attribute("height"));
  if (width === undefined || height === undefined) {
    const box = (attribute("viewBox") ?? "").trim().split(/[\s,]+/u);
    if (box.length !== 4) return null;
    width = sizeOf(box[2]);
    height = sizeOf(box[3]);
    if (width === undefined || height === undefined) return null;
  }
  const w = Math.ceil(width);
  const h = Math.ceil(height);
  return w >= 1 && h >= 1 && w <= MAX_SIDE && h <= MAX_SIDE ? [w, h] : null;
}

/**
 * The sanitized SVG, or undefined when the bytes are not one whole SVG document
 * within the limits (not strict UTF-8, malformed, a DOCTYPE with a subset, a root
 * that is not svg, too large or too many elements). With `descriptions: false` the title and desc
 * elements, which are never drawn, are left out too.
 */
export function sanitizeSvg(
  input: Uint8Array,
  { descriptions = true }: { readonly descriptions?: boolean } = {},
): SvgSanitized | undefined {
  if (input.length === 0 || input.length > SVG_MAX_BYTES) return undefined;
  let text = decodeStrictUtf8(input);
  if (text === null) return undefined;
  if (text.startsWith("﻿")) text = text.slice(1);
  let removedParts = 0;
  const prologue = prologueEnd(text);
  PLAIN_DOCTYPE.lastIndex = prologue;
  if (PLAIN_DOCTYPE.test(text)) {
    text = text.slice(0, prologue) + text.slice(PLAIN_DOCTYPE.lastIndex);
    removedParts += 1;
  }
  const read = readXml(Buffer.from(text, "utf8"), LIMITS);
  if (!read.ok || read.root.ns !== SVG_NS || read.root.local !== "svg") return undefined;

  let elements = 0;
  const ids = new Map<string, Out>();
  const uses: { node: Out; parent: Out; target: string }[] = [];

  const attributesOf = (element: XmlElement): [string, string][] => {
    const kept: [string, string][] = [];
    for (const { ns, local, value } of element.attributes) {
      if (ns === "" && local === "id" && ID.test(value) && !ids.has(value)) {
        kept.push(["id", value]);
      } else if (
        ((ns === "" || ns === XLINK_NS) && local === "href") ||
        (ns === XML_NS && local === "space")
      ) {
        if (local === "space" && (value === "preserve" || value === "default")) {
          kept.push(["xml:space", value]);
        } else if (
          local === "href" &&
          HREF_ELEMENTS.has(element.local) &&
          LOCAL_REF.test(value) &&
          !kept.some(([name]) => name === "href")
        ) {
          kept.push(["href", value]);
        } else removedParts += 1;
      } else if (ns === "" && local === "style") {
        const style = cleanStyle(value, element.local);
        removedParts += style.removed;
        if (style.kept !== "") kept.push(["style", style.kept]);
      } else if (
        ns === "" &&
        (PRESENTATION.has(local) || GEOMETRY.has(local)) &&
        markerAllowed(local, element.local) &&
        safeValue(value, local)
      ) {
        kept.push([local, value]);
      } else removedParts += 1;
    }
    return kept;
  };

  /** The kept children of `element`, appended to `into`. */
  const walk = (element: XmlElement, into: Out, inText: boolean) => {
    for (const child of element.children) {
      if (typeof child === "string") {
        if (inText) into.children.push(child);
        continue;
      }
      elements += 1;
      if (elements > SVG_MAX_ELEMENTS) throw new TooLarge();
      if (child.ns === SVG_NS && UNWRAPPED.has(child.local)) {
        removedParts += 1;
        walk(child, into, inText);
        continue;
      }
      if (
        child.ns !== SVG_NS ||
        !ELEMENTS.has(child.local) ||
        (!descriptions && DESCRIPTIONS.has(child.local))
      ) {
        removedParts += 1;
        continue;
      }
      const node: Out = {
        name: child.local,
        attributes: attributesOf(child),
        children: [],
        use: child.local === "use",
      };
      const id = node.attributes.find(([name]) => name === "id")?.[1];
      if (id !== undefined) ids.set(id, node);
      if (node.use) {
        const href = node.attributes.find(([name]) => name === "href")?.[1];
        uses.push({ node, parent: into, target: href?.slice(1) ?? "" });
      }
      into.children.push(node);
      walk(child, node, TEXT_ELEMENTS.has(child.local));
    }
  };

  const root: Out = { name: "svg", attributes: attributesOf(read.root), children: [], use: false };
  try {
    walk(read.root, root, false);
  } catch (error) {
    if (error instanceof TooLarge) return undefined;
    throw error;
  }

  // A `use` is kept only when it names an element of this file that has no `use`
  // inside (and is not one), and only the first SVG_MAX_USES of them. Whether a
  // subtree holds a `use` is worked out once per element, and the dropped ones leave
  // their parents in one pass, so this stays linear in the number of elements.
  const holdsUse = new Map<Out, boolean>();
  const hasUse = (node: Out): boolean => {
    let known = holdsUse.get(node);
    if (known === undefined) {
      known = node.use;
      for (const child of node.children) {
        if (typeof child !== "string" && hasUse(child)) known = true;
      }
      holdsUse.set(node, known);
    }
    return known;
  };
  const dropped = new Set<Out>();
  const parents = new Set<Out>();
  let keptUses = 0;
  for (const { node, parent, target } of uses) {
    const named = ids.get(target);
    if (named === undefined || hasUse(named) || keptUses >= SVG_MAX_USES) {
      dropped.add(node);
      parents.add(parent);
      removedParts += 1;
    } else keptUses += 1;
  }
  for (const parent of parents) {
    const kept = parent.children.filter(
      (child) => typeof child === "string" || !dropped.has(child),
    );
    parent.children.splice(0, parent.children.length, ...kept);
  }

  // What a reader would draw: each element once, plus, for every reference, the cost of
  // what it names (a marker once per vertex). Worked out once per element, so linear in
  // elements and references. A reference that leads back to where it started is a
  // cycle; it, a chain deeper than MAX_REFERENCE_DEPTH or more than SVG_MAX_DRAWN in
  // all refuse the file. Nested paint servers, masks, clip paths and markers can then
  // not multiply a small file into millions of drawn elements.
  const drawn = new Map<Out, number>();
  const open = new Set<Out>();
  const costOf = (node: Out): number => {
    const known = drawn.get(node);
    if (known !== undefined) return known;
    if (open.has(node) || open.size >= MAX_REFERENCE_DEPTH) throw new TooLarge();
    open.add(node);
    let total = 1;
    for (const child of node.children) {
      if (typeof child !== "string") total += costOf(child);
      if (total > SVG_MAX_DRAWN) throw new TooLarge();
    }
    const vertices = verticesOf(node);
    for (const { id, marker } of referencesOf(node)) {
      const named = ids.get(id);
      if (named === undefined) continue;
      total += costOf(named) * (marker ? vertices : 1);
      if (total > SVG_MAX_DRAWN) throw new TooLarge();
    }
    open.delete(node);
    drawn.set(node, total);
    return total;
  };
  try {
    costOf(root);
  } catch (error) {
    if (error instanceof TooLarge) return undefined;
    throw error;
  }

  const bytes = Buffer.from(serialize(root, true), "utf8");
  if (bytes.length > SVG_MAX_BYTES) return undefined;
  const size = dimensionsOf(root);
  return {
    bytes,
    pixelWidth: size?.[0] ?? null,
    pixelHeight: size?.[1] ?? null,
    removedParts,
  };
}
