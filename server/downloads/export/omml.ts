// LaTeX to Word equation (OMML) for the DOCX export: Temml (MIT, with its mhchem `\ce`) turns
// the LaTeX into MathML, and the converter below turns that MathML into `m:oMath`, so Word
// opens the formula as an editable equation, not as text. The same input gives the same bytes.
import temml from "temml";
import type { FormulaMacro } from "../../domain/index.ts";
import { normalizeUnits } from "./si-units.ts";
import { xmlEscape } from "./xml.ts";

/** Namespace of the OMML elements; the writer declares it only when a work has a formula. */
export const MATH_NS = "http://schemas.openxmlformats.org/officeDocument/2006/math";

/** A longer formula is not converted; the caller prints its LaTeX as text (never silently cut). */
export const MAX_TEX_LENGTH = 4000;
/** What Temml takes only in display mode, also when the writer asks for an inline `m:oMath`. */
const DISPLAY_ONLY =
  /\\tag(?![A-Za-z])|\\begin\s*\{(?:align|alignat|gather|equation|multline|split|CD)\*?\}/;
/** The characters all macros of a work may write into one formula; past it the formula stays text. */
const MAX_MACRO_OUTPUT = 20_000;
const UNIT_COMMANDS: ReadonlySet<string> = new Set(["\\SI", "\\num", "\\unit"]);
/** A command, a place for an argument, or one other character of a macro body. */
const BODY_TOKEN = /\\(?:[A-Za-z]+|[^A-Za-z])|#[1-9]|[^\\]/gu;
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

const isEmptyGroup = (node: MathNode | undefined): boolean =>
  node !== undefined && node.tag === "mrow" && node.kids.length === 0;

// Code points of the signs that end the operand of an n-ary operator (a sum or an integral
// takes what follows up to the next + - = or the like, as Word's own equation editor does).
const OPERAND_END = new Set([
  0x2b, 0x2d, 0x2212, 0x3d, 0x3c, 0x3e, 0xb1, 0x2264, 0x2265, 0x2260, 0x2248, 0x2c, 0x3b, 0x2192,
]);
const endsOperand = (item: Item): boolean =>
  isNode(item) &&
  item.tag === "mo" &&
  [...textOf(item).trim()].length === 1 &&
  OPERAND_END.has(codeOf(textOf(item).trim()));

type NaryParts = {
  readonly op: string;
  readonly sub?: MathNode;
  readonly sup?: MathNode;
  readonly under: boolean;
};

/** A big operator with its limits, as Temml writes it (alone, in scripts or over and under). */
function naryParts(item: Item): NaryParts | undefined {
  if (!isNode(item)) return undefined;
  const node =
    item.tag === "mrow" && elements(item).length === 1 && item.kids.length === 1
      ? elements(item)[0]!
      : item;
  const kids = elements(node);
  const op = operatorChar(kids[0]);
  if (node.tag === "mo") {
    const own = textOf(node).trim();
    return isNary(own) ? { op: own, under: false } : undefined;
  }
  if (op === undefined || !isNary(op)) return undefined;
  switch (node.tag) {
    case "msub":
      return { op, ...(kids[1] ? { sub: kids[1] } : {}), under: false };
    case "msup":
      return { op, ...(kids[1] ? { sup: kids[1] } : {}), under: false };
    case "msubsup":
      return {
        op,
        ...(kids[1] ? { sub: kids[1] } : {}),
        ...(kids[2] ? { sup: kids[2] } : {}),
        under: false,
      };
    case "munder":
      return { op, ...(kids[1] ? { sub: kids[1] } : {}), under: true };
    case "mover":
      return { op, ...(kids[1] ? { sup: kids[1] } : {}), under: true };
    case "munderover":
      return {
        op,
        ...(kids[1] ? { sub: kids[1] } : {}),
        ...(kids[2] ? { sup: kids[2] } : {}),
        under: true,
      };
    default:
      return undefined;
  }
}

/**
 * The last atom of a group and what stands before it: a script binds to one letter, but Temml
 * writes an mhchem element group (`CO`) as one identifier.
 */
function splitLast(node: MathNode): [MathNode | undefined, MathNode] {
  if (node.tag === "mi") {
    // An element symbol is a capital and the small letters after it (`Fe`, `O`): the last one
    // is the atom the script belongs to; what stands before it stays unscripted.
    const letters = [...textOf(node)];
    let at = letters.length - 1;
    while (at > 0 && !/^\p{Lu}$/u.test(letters[at]!)) at -= 1;
    if (at < 1) return [undefined, node];
    const mi = (text: string): MathNode => ({ tag: "mi", attrs: node.attrs, kids: [text] });
    return [mi(letters.slice(0, at).join("")), mi(letters.slice(at).join(""))];
  }
  const parts = node.kids.filter((k) => !isNode(k) || k.tag !== "mspace");
  const last = parts[parts.length - 1];
  if (["mrow", "mpadded", "mstyle"].includes(node.tag) && last !== undefined && isNode(last)) {
    const [rest, atom] = splitLast(last);
    const before = parts.slice(0, -1);
    const kids = rest === undefined ? before : [...before, rest];
    return [kids.length === 0 ? undefined : { tag: node.tag, attrs: node.attrs, kids }, atom];
  }
  return [undefined, node];
}

function sequence(items: readonly Item[]): string {
  // mhchem writes a script on an empty base (`{}_2`): it belongs to the atom before it.
  const list: Item[] = [];
  for (const item of items) {
    const kids = isNode(item) ? elements(item) : [];
    const previous = list[list.length - 1];
    if (
      isNode(item) &&
      (item.tag === "msub" || item.tag === "msup" || item.tag === "msubsup") &&
      isEmptyGroup(kids[0]) &&
      previous !== undefined &&
      isNode(previous)
    ) {
      const [rest, last] = splitLast(previous);
      list.pop();
      if (rest !== undefined) list.push(rest);
      list.push({ tag: item.tag, attrs: item.attrs, kids: [last, ...kids.slice(1)] });
    } else list.push(item);
  }
  let out = "";
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i]!;
    const parts = naryParts(item);
    if (parts === undefined) {
      out += isNode(item) ? convert(item) : mathRun(item, "default");
      continue;
    }
    let end = i + 1;
    while (end < list.length && !endsOperand(list[end]!)) end += 1;
    out += nary(parts, sequence(list.slice(i + 1, end)));
    i = end - 1;
  }
  return out;
}

function operatorChar(node: MathNode | undefined): string | undefined {
  if (node === undefined) return undefined;
  const inner = node.tag === "mrow" && elements(node).length === 1 ? elements(node)[0]! : node;
  return inner.tag === "mo" ? textOf(inner).trim() : undefined;
}

function nary(parts: NaryParts, body: string): string {
  const props =
    `<m:naryPr><m:chr m:val="${xmlEscape(parts.op)}"/><m:limLoc m:val="${parts.under ? "undOvr" : "subSup"}"/>` +
    (parts.sub === undefined ? '<m:subHide m:val="1"/>' : "") +
    (parts.sup === undefined ? '<m:supHide m:val="1"/>' : "") +
    "</m:naryPr>";
  return wrap("nary", `${props}${arg(parts.sub, "sub")}${arg(parts.sup, "sup")}${wrap("e", body)}`);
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

/** The space before a tag and between two pairs of columns. */
const GAP = "   ";
const classesOf = (node: MathNode): string[] => (node.attrs.class ?? "").split(" ");
/** What Temml writes in the last cell of a row of a tagged table: `\tag`, a counter or nothing. */
const isTagCell = (cell: MathNode | undefined): boolean =>
  cell !== undefined &&
  cell.kids.length === 1 &&
  isNode(cell.kids[0]!) &&
  (classesOf(cell.kids[0]).includes("tml-tag") ||
    (cell.kids[0].tag === "mtext" && textOf(cell.kids[0]) === ""));

/**
 * The rows of `align`, `gather`, `equation` and the like as Word's equation array, or
 * `undefined` for another table. As in LaTeX, `&` stands between the columns: every odd one is
 * where the rows align, every even one parts two pairs of columns. The `\tag` closes its row.
 */
function equationRows(node: MathNode): string | undefined {
  if (node.attrs.displaystyle !== "true") return undefined;
  const cells = elements(node).map((row) => elements(row));
  // Temml frames the rows of a table with tags by an empty first cell and a tag cell.
  const tagged = cells.every(
    (row) => row.length > 2 && row[0]!.kids.length === 0 && isTagCell(row[row.length - 1]),
  );
  const single = cells.length === 1 && cells[0]!.length === 1;
  if (!tagged && !single && !classesOf(node).includes("tml-jot")) return undefined;
  // A literal `&` would be read as an align mark; the matrix keeps it.
  if (cells.length > 1 && textOf(node).includes("&")) return undefined;
  const rows = cells.map((row) => (tagged ? row.slice(1, -1) : row).map(convert));
  const tags = cells.map((row) => (tagged ? convert(row[row.length - 1]!) : ""));
  const gap = mathRun(GAP, "default");
  if (rows.length === 1) return rows[0]!.join("") + (tags[0] ? gap + tags[0] : "");
  const mark = mathRun("&", "default");
  const columns = Math.max(...rows.map((row) => row.length));
  const lines = rows.map((row, r) => {
    const tag = tags[r]!;
    if (columns === 1) return row.join("") + (tag ? gap + tag : "");
    // The tag is one more pair of columns, so the tags of the rows align as well.
    const all = [...row];
    if (tag) {
      while (all.length < columns + (columns % 2)) all.push("");
      all.push("", tag);
    }
    return all.map((cell, c) => (c === 0 ? "" : c % 2 === 0 ? gap + mark : mark) + cell).join("");
  });
  return wrap("eqArr", lines.map((line) => wrap("e", line)).join(""));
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
    inner.length === 1 && inner[0]!.tag === "mtable" ? convert(inner[0]!) : sequence(inner);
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
    case "mtd":
      return sequence(node.kids);
    case "menclose":
      // A box is Word's border box; any other notation (strike, circle...) has no object here.
      if (node.attrs.notation !== "box") throw new Error("unsupported menclose notation");
      return wrap("borderBox", wrap("e", sequence(node.kids)));
    case "mrow":
      // Temml writes \boxed as a group with a CSS border.
      if ((node.attrs.style ?? "").includes("border:"))
        return wrap("borderBox", wrap("e", sequence(node.kids)));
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
      // Temml writes a zero-width space after an mhchem atom; only a real width is a space.
      return node.attrs.width === undefined ? "" : mathRun(" ", "default");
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
      return wrap("sSubSup", `${arg(kids[0], "e")}${arg(kids[1], "sub")}${arg(kids[2], "sup")}`);
    }
    case "munder":
    case "mover":
    case "munderover": {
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
      return equationRows(node) ?? table(node);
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

/** What a Temml macro written as a function is given: arguments as tokens in stack order. */
type MacroContext = { consumeArgs(count: number): { readonly text: string }[][] };

/** TeX source of tokens: a command keeps apart from a letter after it. */
function joinTokens(tokens: readonly string[]): string {
  let out = "";
  for (const token of tokens) {
    if (/^[A-Za-z]/.test(token) && /\\[A-Za-z]+$/.test(out)) out += " ";
    out += token;
  }
  return out;
}

/**
 * The macros of a work (document v5 §2.25) as Temml macros. Each takes the declared number of
 * arguments, used in the body or not. All
 * calls in a formula share one output budget; past it the formula stays its LaTeX.
 */
function temmlMacros(macros: readonly FormulaMacro[]): Record<string, (c: MacroContext) => string> {
  let left = MAX_MACRO_OUTPUT;
  return Object.fromEntries(
    macros.map(({ name, args: count, body }) => {
      const tokens = body.match(BODY_TOKEN) ?? [];
      return [
        name,
        (context: MacroContext) => {
          const args = context
            .consumeArgs(count)
            .map((arg) => joinTokens(arg.map((token) => token.text).reverse()));
          if (args.some((arg) => arg.includes("#"))) throw new Error("argument of a macro with #");
          const parts = tokens.map((t) => (/^#[1-9]$/.test(t) ? args[Number(t[1]) - 1]! : t));
          left -= parts.reduce((sum, part) => sum + part.length, 0);
          if (left < 0) throw new Error("macros of the formula write too much");
          return normalizeUnits(joinTokens(parts));
        },
      ];
    }),
  );
}

/**
 * The OMML of a LaTeX formula, or `null` when it cannot be converted (invalid, too long, an
 * unknown command): the caller then prints the LaTeX itself, so the formula is never lost.
 * `block` is a display formula (`m:oMathPara`); otherwise an inline `m:oMath`. `macros` are those
 * of the work; without them the result is the one it always was.
 */
export function texToOmml(
  tex: string,
  block: boolean,
  macros: readonly FormulaMacro[] = [],
): string | null {
  if (tex.trim() === "" || tex.length > MAX_TEX_LENGTH) return null;
  try {
    // A macro of the work with the name of a unit command is what the author meant by it.
    const source = macros.some((m) => UNIT_COMMANDS.has(m.name)) ? tex : normalizeUnits(tex);
    const called = new Set(source.match(/\\[A-Za-z]+/g));
    const written = [source, ...macros.filter((m) => called.has(m.name)).map((m) => m.body)];
    const mathMl = temml.renderToString(source, {
      xml: true,
      throwOnError: true,
      displayMode: block || written.some((text) => DISPLAY_ONLY.test(text)),
      trust: false,
      strict: false,
      maxExpand: 500,
      ...(macros.length > 0 ? { macros: temmlMacros(macros) } : {}),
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
