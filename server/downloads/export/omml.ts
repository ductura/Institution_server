// LaTeX to Word equation (OMML) for the DOCX export: Temml (MIT, with its mhchem `\ce`) turns
// the LaTeX into MathML, and the converter below turns that MathML into `m:oMath`, so Word
// opens the formula as an editable equation, not as text. The same input gives the same bytes.
import temml from "temml";
import { xmlEscape } from "./xml.ts";

/** Namespace of the OMML elements; the writer declares it only when a work has a formula. */
export const MATH_NS = "http://schemas.openxmlformats.org/officeDocument/2006/math";

/** A longer formula is not converted; the caller prints its LaTeX as text (never silently cut). */
export const MAX_TEX_LENGTH = 4000;
const MAX_DEPTH = 64;
const MAX_NODES = 5000;

type MathNode = { readonly tag: string; readonly attrs: Record<string, string>; kids: Item[] };
type Item = MathNode | string;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decode(text: string): string {
  return text.replace(/&([a-z]+);/g, (whole, name: string) => ENTITIES[name] ?? whole);
}

/** Parses the well-formed MathML Temml writes (no comments, CDATA or processing instructions). */
function parseMathMl(source: string): MathNode {
  const root: MathNode = { tag: "#root", attrs: {}, kids: [] };
  const stack: MathNode[] = [root];
  const token = /<(\/?)([A-Za-z][\w:-]*)((?:\s+[\w:-]+="[^"]*")*)\s*(\/?)>|([^<]+)/g;
  let count = 0;
  for (const m of source.matchAll(token)) {
    count += 1;
    if (count > MAX_NODES * 4) throw new Error("mathml too large");
    const top = stack[stack.length - 1]!;
    if (m[5] !== undefined) {
      if (m[5].trim() !== "" || top.tag === "mtext" || top.tag === "mi" || top.tag === "mo")
        top.kids.push(decode(m[5]));
      continue;
    }
    const tag = m[2]!.replace(/^.*:/, "");
    if (m[1] === "/") {
      if (stack.length < 2 || top.tag !== tag) throw new Error("mathml not well formed");
      stack.pop();
      continue;
    }
    const attrs: Record<string, string> = {};
    for (const a of (m[3] ?? "").matchAll(/([\w:-]+)="([^"]*)"/g)) attrs[a[1]!] = decode(a[2]!);
    const node: MathNode = { tag, attrs, kids: [] };
    top.kids.push(node);
    if (m[4] !== "/") {
      if (stack.length > MAX_DEPTH) throw new Error("mathml too deep");
      stack.push(node);
    }
  }
  if (stack.length !== 1) throw new Error("mathml not well formed");
  const math = root.kids.find((k): k is MathNode => typeof k !== "string" && k.tag === "math");
  if (math === undefined) throw new Error("no math element");
  return math;
}

const isNode = (item: Item): item is MathNode => typeof item !== "string";
const elements = (node: MathNode): MathNode[] => node.kids.filter(isNode);
const textOf = (node: MathNode): string =>
  node.kids.map((k) => (isNode(k) ? textOf(k) : k)).join("");

const FONT = '<w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/></w:rPr>';

function mathRun(text: string, kind: "default" | "plain" | "text"): string {
  if (text === "") return "";
  const props =
    kind === "plain"
      ? '<m:rPr><m:sty m:val="p"/></m:rPr>'
      : kind === "text"
        ? "<m:rPr><m:nor/></m:rPr>"
        : "";
  return `<m:r>${props}${FONT}<m:t xml:space="preserve">${xmlEscape(text)}</m:t></m:r>`;
}

// Code points, not text: the big operators Word keeps as one n-ary object with its limits
// (sum, product, coproduct, the integrals, the big and/or/intersection/union, the big circled
// operators) and the brackets it keeps as a delimiter object.
const NARY = new Set([
  0x2211, 0x220f, 0x2210, 0x222b, 0x222c, 0x222d, 0x222e, 0x222f, 0x2230, 0x2231, 0x2232, 0x2233,
  0x22c0, 0x22c1, 0x22c2, 0x22c3, 0x2a00, 0x2a01, 0x2a02, 0x2a04, 0x2a06,
]);
const BRACKETS = new Set([
  0x28, 0x29, 0x5b, 0x5d, 0x7b, 0x7d, 0x7c, 0x2016, 0x27e8, 0x27e9, 0x230a, 0x230b, 0x2308, 0x2309,
]);
const codeOf = (text: string): number => text.codePointAt(0) ?? 0;
const isNary = (op: string): boolean => [...op].length === 1 && NARY.has(codeOf(op));
const isBracket = (op: string): boolean =>
  op === "" || ([...op].length === 1 && BRACKETS.has(codeOf(op)));

const wrap = (tag: string, inner: string): string => `<m:${tag}>${inner}</m:${tag}>`;
const arg = (node: MathNode | undefined, tag: string): string =>
  wrap(tag, node === undefined ? "" : convert(node));
const chr = (props: string, value: string): string =>
  wrap(props, `<m:chr m:val="${xmlEscape(value)}"/>`);

function sequence(nodes: readonly Item[]): string {
  return nodes.map((k) => (isNode(k) ? convert(k) : mathRun(k, "default"))).join("");
}

function operatorChar(node: MathNode | undefined): string | undefined {
  if (node === undefined) return undefined;
  const inner = node.tag === "mrow" && elements(node).length === 1 ? elements(node)[0]! : node;
  return inner.tag === "mo" ? textOf(inner).trim() : undefined;
}

function nary(
  op: string,
  sub: MathNode | undefined,
  sup: MathNode | undefined,
  under: boolean,
): string {
  const props =
    `<m:naryPr><m:chr m:val="${xmlEscape(op)}"/><m:limLoc m:val="${under ? "undOvr" : "subSup"}"/>` +
    (sub === undefined ? '<m:subHide m:val="1"/>' : "") +
    (sup === undefined ? '<m:supHide m:val="1"/>' : "") +
    "</m:naryPr>";
  return wrap("nary", `${props}${arg(sub, "sub")}${arg(sup, "sup")}<m:e/>`);
}

function table(node: MathNode): string {
  const rows = elements(node)
    .filter((r) => r.tag === "mtr" || r.tag === "mlabeledtr")
    .map((r) =>
      wrap(
        "mr",
        elements(r)
          .filter((c) => c.tag === "mtd")
          .map((c) => arg(c, "e"))
          .join(""),
      ),
    );
  return wrap("m", rows.join(""));
}

/** A group opened by a bracket and closed by one is a Word delimiter object with its content. */
function delimited(node: MathNode): string | undefined {
  const parts = node.kids.filter(isNode);
  if (parts.length < 2) return undefined;
  const first = parts[0]!;
  const last = parts[parts.length - 1]!;
  if (first.tag !== "mo" || last.tag !== "mo") return undefined;
  if (first.attrs.form !== "prefix" && first.attrs.fence !== "true") return undefined;
  if (last.attrs.form !== "postfix" && last.attrs.fence !== "true") return undefined;
  const open = textOf(first).trim();
  const close = textOf(last).trim();
  if (!isBracket(open) || !isBracket(close)) return undefined;
  const inner = parts.slice(1, -1);
  const body =
    inner.length === 1 && inner[0]!.tag === "mtable" ? table(inner[0]!) : sequence(inner);
  const props = `<m:dPr><m:begChr m:val="${xmlEscape(open)}"/><m:endChr m:val="${xmlEscape(close)}"/></m:dPr>`;
  return wrap("d", `${props}${wrap("e", body)}`);
}

function convert(node: MathNode): string {
  const kids = elements(node);
  switch (node.tag) {
    case "math":
    case "mstyle":
    case "mpadded":
    case "semantics":
    case "menclose":
    case "mtd":
      return sequence(node.kids);
    case "mrow":
      return delimited(node) ?? sequence(node.kids);
    case "mi": {
      const text = textOf(node);
      const plain = node.attrs.mathvariant === "normal" || [...text].length > 1;
      return mathRun(text, plain ? "plain" : "default");
    }
    case "mn":
    case "mo":
      return mathRun(textOf(node), "default");
    case "mtext":
      return mathRun(textOf(node), "text");
    case "mspace":
      return mathRun(" ", "default");
    case "mfrac": {
      const bar =
        node.attrs.linethickness !== undefined && Number.parseFloat(node.attrs.linethickness) === 0;
      return wrap(
        "f",
        `${bar ? '<m:fPr><m:type m:val="noBar"/></m:fPr>' : ""}${arg(kids[0], "num")}${arg(kids[1], "den")}`,
      );
    }
    case "msqrt":
      return wrap(
        "rad",
        `<m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/>${wrap("e", sequence(node.kids))}`,
      );
    case "mroot":
      return wrap("rad", `${arg(kids[1], "deg")}${arg(kids[0], "e")}`);
    case "msup":
      return wrap("sSup", `${arg(kids[0], "e")}${arg(kids[1], "sup")}`);
    case "msub":
      return wrap("sSub", `${arg(kids[0], "e")}${arg(kids[1], "sub")}`);
    case "msubsup": {
      const op = operatorChar(kids[0]);
      if (op !== undefined && isNary(op)) return nary(op, kids[1], kids[2], false);
      return wrap("sSubSup", `${arg(kids[0], "e")}${arg(kids[1], "sub")}${arg(kids[2], "sup")}`);
    }
    case "munder":
    case "mover":
    case "munderover": {
      const op = operatorChar(kids[0]);
      if (op !== undefined && isNary(op)) {
        return node.tag === "munder"
          ? nary(op, kids[1], undefined, true)
          : node.tag === "mover"
            ? nary(op, undefined, kids[1], true)
            : nary(op, kids[1], kids[2], true);
      }
      const accent = operatorChar(kids[1]);
      // Temml writes \hat, \vec, \bar and \dot as a small, non-stretchy mark over the base.
      const accentMark = kids[1]?.tag === "mo" && kids[1].attrs.stretchy === "false";
      if (
        node.tag === "mover" &&
        accent !== undefined &&
        (node.attrs.accent === "true" || accentMark)
      ) {
        return wrap("acc", `${chr("accPr", accent)}${arg(kids[0], "e")}`);
      }
      if (node.tag === "munderover") {
        return wrap(
          "limUpp",
          `${arg(wrapNode("munder", kids[0], kids[1]), "e")}${arg(kids[2], "lim")}`,
        );
      }
      return node.tag === "munder"
        ? wrap("limLow", `${arg(kids[0], "e")}${arg(kids[1], "lim")}`)
        : wrap("limUpp", `${arg(kids[0], "e")}${arg(kids[1], "lim")}`);
    }
    case "mtable":
      return table(node);
    case "mphantom":
      return wrap("phant", wrap("e", sequence(node.kids)));
    case "annotation":
    case "annotation-xml":
      return "";
    default:
      // An element without an OMML counterpart keeps its content, so no symbol is lost.
      return sequence(node.kids);
  }
}

function wrapNode(tag: string, ...kids: (MathNode | undefined)[]): MathNode {
  return { tag, attrs: {}, kids: kids.filter((k): k is MathNode => k !== undefined) };
}

/**
 * The OMML of a LaTeX formula, or `null` when it cannot be converted (invalid, too long, an
 * unknown command): the caller then prints the LaTeX itself, so the formula is never lost.
 * `block` is a display formula (`m:oMathPara`); otherwise an inline `m:oMath`.
 */
export function texToOmml(tex: string, block: boolean): string | null {
  if (tex.trim() === "" || tex.length > MAX_TEX_LENGTH) return null;
  try {
    const mathMl = temml.renderToString(tex, {
      xml: true,
      throwOnError: true,
      displayMode: block,
      trust: false,
      strict: false,
      maxExpand: 500,
    });
    const body = convert(parseMathMl(mathMl));
    if (body === "") return null;
    return block
      ? `<m:oMathPara><m:oMath>${body}</m:oMath></m:oMathPara>`
      : `<m:oMath>${body}</m:oMath>`;
  } catch {
    return null;
  }
}
