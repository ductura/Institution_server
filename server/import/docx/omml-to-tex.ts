// A Word equation (OMML, `m:oMath`) as LaTeX (FORM-OMML-UVOZ-SRV). The DOCX reader into
// document v4 turns each equation into a formula node instead of leaving it out. Only the
// element tree already read by the strict XML reader is looked at: nothing is run, fetched or
// expanded. The conversion is total: an element it does not know is read through its children,
// so the text of the equation is never silently lost; when the result would be empty or too
// long it returns `null` and the caller counts the equation as left out.
import { attributeOf, elementsOf, type XmlElement } from "./xml.ts";

export const MATH_NS = "http://schemas.openxmlformats.org/officeDocument/2006/math";
const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

/** The LaTeX of one equation is never longer than this; a longer one is left out and counted. */
export const OMML_MAX_TEX_LENGTH = 20_000;
/** Nesting deeper than this is left out (the XML reader already bounds the depth). */
const MAX_DEPTH = 48;

class TooBig extends Error {}

const isM = (e: XmlElement, local: string) => e.ns === MATH_NS && e.local === local;
const childM = (e: XmlElement, local: string) => elementsOf(e).find((c) => isM(c, local));
const valM = (e: XmlElement | undefined) =>
  e === undefined ? undefined : attributeOf(e, MATH_NS, "val");
/** An `m:` boolean property: present without a value or with a true value. */
const flag = (e: XmlElement | undefined) =>
  e !== undefined && !["0", "false", "off"].includes(valM(e) ?? "1");

/** Unicode to LaTeX for symbols that are not letters or digits. */
const SYMBOLS: Readonly<Record<number, string>> = {
  0x005c: "\\backslash ", // \
  0x007b: "\\{", // {
  0x007d: "\\}", // }
  0x007e: "\\sim ", // ~
  0x0023: "\\#", // #
  0x0024: "\\$", // $
  0x0025: "\\%", // %
  0x005f: "\\_", // _
  0x005e: "\\textasciicircum ", // ^
  0x0026: "\\&", // &
  0x00d7: "\\times ", // ×
  0x00f7: "\\div ", // ÷
  0x00b7: "\\cdot ", // ·
  0x22c5: "\\cdot ", // ⋅
  0x00b1: "\\pm ", // ±
  0x2213: "\\mp ", // ∓
  0x2264: "\\leq ", // ≤
  0x2265: "\\geq ", // ≥
  0x2260: "\\neq ", // ≠
  0x2248: "\\approx ", // ≈
  0x2261: "\\equiv ", // ≡
  0x226a: "\\ll ", // ≪
  0x226b: "\\gg ", // ≫
  0x221e: "\\infty ", // ∞
  0x2192: "\\to ", // →
  0x2190: "\\leftarrow ", // ←
  0x2194: "\\leftrightarrow ", // ↔
  0x21d2: "\\Rightarrow ", // ⇒
  0x21d0: "\\Leftarrow ", // ⇐
  0x21d4: "\\Leftrightarrow ", // ⇔
  0x21a6: "\\mapsto ", // ↦
  0x2208: "\\in ", // ∈
  0x2209: "\\notin ", // ∉
  0x220b: "\\ni ", // ∋
  0x2282: "\\subset ", // ⊂
  0x2283: "\\supset ", // ⊃
  0x2286: "\\subseteq ", // ⊆
  0x2287: "\\supseteq ", // ⊇
  0x222a: "\\cup ", // ∪
  0x2229: "\\cap ", // ∩
  0x2205: "\\emptyset ", // ∅
  0x2200: "\\forall ", // ∀
  0x2203: "\\exists ", // ∃
  0x2202: "\\partial ", // ∂
  0x2207: "\\nabla ", // ∇
  0x221d: "\\propto ", // ∝
  0x223c: "\\sim ", // ∼
  0x2245: "\\cong ", // ≅
  0x2227: "\\wedge ", // ∧
  0x2228: "\\vee ", // ∨
  0x00ac: "\\neg ", // ¬
  0x2026: "\\ldots ", // …
  0x22ef: "\\cdots ", // ⋯
  0x22ee: "\\vdots ", // ⋮
  0x22f1: "\\ddots ", // ⋱
  0x00b0: "^{\\circ}", // °
  0x2032: "'", // ′
  0x2220: "\\angle ", // ∠
  0x22a5: "\\perp ", // ⊥
  0x2225: "\\parallel ", // ∥
  0x2218: "\\circ ", // ∘
  0x2295: "\\oplus ", // ⊕
  0x2297: "\\otimes ", // ⊗
  0x2217: "*", // ∗
  0x2212: "-", // −
  0x210f: "\\hbar ", // ℏ
  0x2113: "\\ell ", // ℓ
  0x211d: "\\mathbb{R}", // ℝ
  0x2115: "\\mathbb{N}", // ℕ
  0x2124: "\\mathbb{Z}", // ℤ
  0x211a: "\\mathbb{Q}", // ℚ
  0x2102: "\\mathbb{C}", // ℂ
  0x2211: "\\sum ", // ∑
  0x220f: "\\prod ", // ∏
  0x222b: "\\int ", // ∫
  0x222c: "\\iint ", // ∬
  0x222d: "\\iiint ", // ∭
  0x222e: "\\oint ", // ∮
  0x22c3: "\\bigcup ", // ⋃
  0x22c2: "\\bigcap ", // ⋂
  0x03b1: "\\alpha ", // α
  0x03b2: "\\beta ", // β
  0x03b3: "\\gamma ", // γ
  0x03b4: "\\delta ", // δ
  0x03b5: "\\varepsilon ", // ε
  0x03f5: "\\epsilon ", // ϵ
  0x03b6: "\\zeta ", // ζ
  0x03b7: "\\eta ", // η
  0x03b8: "\\theta ", // θ
  0x03d1: "\\vartheta ", // ϑ
  0x03b9: "\\iota ", // ι
  0x03ba: "\\kappa ", // κ
  0x03bb: "\\lambda ", // λ
  0x03bc: "\\mu ", // μ
  0x03bd: "\\nu ", // ν
  0x03be: "\\xi ", // ξ
  0x03c0: "\\pi ", // π
  0x03c1: "\\rho ", // ρ
  0x03c3: "\\sigma ", // σ
  0x03c2: "\\varsigma ", // ς
  0x03c4: "\\tau ", // τ
  0x03c5: "\\upsilon ", // υ
  0x03c6: "\\varphi ", // φ
  0x03d5: "\\phi ", // ϕ
  0x03c7: "\\chi ", // χ
  0x03c8: "\\psi ", // ψ
  0x03c9: "\\omega ", // ω
  0x0393: "\\Gamma ", // Γ
  0x0394: "\\Delta ", // Δ
  0x0398: "\\Theta ", // Θ
  0x039b: "\\Lambda ", // Λ
  0x039e: "\\Xi ", // Ξ
  0x03a0: "\\Pi ", // Π
  0x03a3: "\\Sigma ", // Σ
  0x03a5: "\\Upsilon ", // Υ
  0x03a6: "\\Phi ", // Φ
  0x03a8: "\\Psi ", // Ψ
  0x03a9: "\\Omega ", // Ω
};

/** Start of each Mathematical Alphanumeric block (26 capitals, then 26 small letters). */
const ALPHANUMERIC: readonly (readonly [number, string])[] = [
  [0x1d400, "\\mathbf"],
  [0x1d434, "\\mathit"],
  [0x1d468, "\\boldsymbol"],
  [0x1d49c, "\\mathcal"],
  [0x1d4d0, "\\mathcal"],
  [0x1d504, "\\mathfrak"],
  [0x1d538, "\\mathbb"],
  [0x1d56c, "\\mathfrak"],
  [0x1d5a0, "\\mathsf"],
  [0x1d5d4, "\\mathsf"],
  [0x1d608, "\\mathsf"],
  [0x1d63c, "\\mathsf"],
  [0x1d670, "\\mathtt"],
];

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

function alphanumeric(codePoint: number): string | undefined {
  for (const [start, command] of ALPHANUMERIC) {
    if (codePoint >= start && codePoint < start + 52) {
      const index = codePoint - start;
      const letter = LETTERS.charAt(index);
      return command === "\\mathit" ? letter : `${command}{${letter}}`;
    }
  }
  return undefined;
}

/** Script styles of `m:scr`. */
const SCRIPT: Readonly<Record<string, string>> = {
  script: "\\mathcal",
  fraktur: "\\mathfrak",
  "double-struck": "\\mathbb",
  "sans-serif": "\\mathsf",
  monospace: "\\mathtt",
};

/** Plain text in `\text{}`: the characters TeX reads as commands are escaped. */
function textOf(text: string): string {
  let out = "";
  for (const ch of text) {
    switch (ch) {
      case "\\":
        out += "\\textbackslash{}";
        break;
      case "{":
      case "}":
      case "#":
      case "$":
      case "%":
      case "&":
      case "_":
        out += `\\${ch}`;
        break;
      case "~":
        out += "\\textasciitilde{}";
        break;
      case "^":
        out += "\\textasciicircum{}";
        break;
      default:
        out += ch;
    }
  }
  return `\\text{${out}}`;
}

type State = { depth: number; align: boolean };

/** Invisible operators (function application, times, separator, plus): no LaTeX for them. */
function stripInvisible(text: string): string {
  let out = "";
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code < 0x2061 || code > 0x2064) out += ch;
  }
  return out;
}

function mathText(text: string, state: State): string {
  let out = "";
  for (const ch of stripInvisible(text)) {
    if (ch === "&" && state.align) {
      out += "&";
      continue;
    }
    const code = ch.codePointAt(0)!;
    const styled = alphanumeric(code);
    if (styled !== undefined) out += styled;
    else out += SYMBOLS[code] ?? ch;
  }
  return out;
}

/** The characters of `m:t` (and `w:t`) of one run. */
function runText(run: XmlElement): string {
  let text = "";
  for (const child of elementsOf(run)) {
    if ((child.ns === MATH_NS || child.ns === W_NS) && child.local === "t") {
      for (const part of child.children) if (typeof part === "string") text += part;
    }
  }
  return text;
}

function run(element: XmlElement, state: State): string {
  const text = runText(element);
  if (text === "") return "";
  const props = childM(element, "rPr");
  const normal = props !== undefined && flag(childM(props, "nor"));
  if (normal) return textOf(text);
  const style = props === undefined ? undefined : valM(childM(props, "sty"));
  const script = props === undefined ? undefined : valM(childM(props, "scr"));
  const body = mathText(text, state);
  const bare = stripInvisible(text);
  if (style === "p" && FUNCTIONS.has(bare)) return `\\${bare} `;
  const scriptCommand = script === undefined ? undefined : SCRIPT[script];
  if (scriptCommand !== undefined) return `${scriptCommand}{${body}}`;
  if (style === "p") return `\\mathrm{${body}}`;
  if (style === "b" || style === "bi") return `\\mathbf{${body}}`;
  return body;
}

const FUNCTIONS = new Set([
  "sin",
  "cos",
  "tan",
  "cot",
  "sec",
  "csc",
  "arcsin",
  "arccos",
  "arctan",
  "sinh",
  "cosh",
  "tanh",
  "coth",
  "log",
  "ln",
  "lg",
  "exp",
  "lim",
  "liminf",
  "limsup",
  "max",
  "min",
  "sup",
  "inf",
  "det",
  "dim",
  "ker",
  "deg",
  "gcd",
  "arg",
  "Pr",
  "hom",
]);

const DELIMITERS: Readonly<Record<number, string>> = {
  0x0028: "(", // (
  0x0029: ")", // )
  0x005b: "[", // [
  0x005d: "]", // ]
  0x007b: "\\{", // {
  0x007d: "\\}", // }
  0x007c: "|", // |
  0x2016: "\\|", // ‖
  0x27e8: "\\langle ", // ⟨
  0x27e9: "\\rangle ", // ⟩
  0x3008: "\\langle ", // 〈
  0x3009: "\\rangle ", // 〉
  0x2308: "\\lceil ", // ⌈
  0x2309: "\\rceil ", // ⌉
  0x230a: "\\lfloor ", // ⌊
  0x230b: "\\rfloor ", // ⌋
  0x002f: "/", // /
};

const ACCENTS: Readonly<Record<number, string>> = {
  0x0302: "\\hat",
  0x02c6: "\\hat", // ˆ
  0x02dc: "\\tilde", // ˜
  0x203e: "\\overline", // ‾
  0x005e: "\\hat", // ^
  0x0303: "\\tilde",
  0x007e: "\\tilde", // ~
  0x0304: "\\bar",
  0x00af: "\\bar", // ¯
  0x0305: "\\overline",
  0x0307: "\\dot",
  0x02d9: "\\dot", // ˙
  0x0308: "\\ddot",
  0x00a8: "\\ddot", // ¨
  0x20d7: "\\vec", // ⃗
  0x2192: "\\vec", // →
  0x030c: "\\check",
  0x02c7: "\\check", // ˇ
  0x0301: "\\acute",
  0x00b4: "\\acute", // ´
  0x0300: "\\grave",
  0x0060: "\\grave", // `
  0x0306: "\\breve",
  0x02d8: "\\breve", // ˘
};

const NARY: Readonly<Record<number, { command: string; integral: boolean }>> = {
  0x2211: { command: "\\sum", integral: false }, // ∑
  0x220f: { command: "\\prod", integral: false }, // ∏
  0x2210: { command: "\\coprod", integral: false }, // ∐
  0x222b: { command: "\\int", integral: true }, // ∫
  0x222c: { command: "\\iint", integral: true }, // ∬
  0x222d: { command: "\\iiint", integral: true }, // ∭
  0x222e: { command: "\\oint", integral: true }, // ∮
  0x22c3: { command: "\\bigcup", integral: false }, // ⋃
  0x22c2: { command: "\\bigcap", integral: false }, // ⋂
  0x22c1: { command: "\\bigvee", integral: false }, // ⋁
  0x22c0: { command: "\\bigwedge", integral: false }, // ⋀
};

/** The characters of the runs of a container, as written. */
function rawText(element: XmlElement, local: string): string {
  const found = childM(element, local);
  if (found === undefined) return "";
  return elementsOf(found)
    .filter((c) => isM(c, "r"))
    .map(runText)
    .join("");
}

/** The content of a container (`m:e`, `m:num`, ...) as LaTeX; `""` when it is missing. */
function arg(element: XmlElement, local: string, state: State): string {
  const found = childM(element, local);
  return found === undefined ? "" : children(found, state);
}

/** A braced group; empty content becomes `{}` so the scripts around it stay well formed. */
const group = (tex: string) => `{${tex}}`;

function children(element: XmlElement, state: State): string {
  if (state.depth > MAX_DEPTH) throw new TooBig();
  const inner: State = { depth: state.depth + 1, align: state.align };
  let out = "";
  for (const child of elementsOf(element)) {
    out += node(child, inner);
    if (out.length > OMML_MAX_TEX_LENGTH) throw new TooBig();
  }
  return out;
}

/** The code point of a character property (`m:chr`, `m:begChr`, ...); `null` when it is empty. */
function chrOf(props: XmlElement | undefined, fallback: number, name = "chr"): number | null {
  const chr = props === undefined ? undefined : childM(props, name);
  const value = valM(chr);
  if (value === undefined) return fallback;
  return value === "" ? null : value.codePointAt(0)!;
}

function delimiter(chr: number | null, left: boolean): string {
  if (chr === null) return ".";
  return DELIMITERS[chr] ?? (left ? "(" : ")");
}

function node(element: XmlElement, state: State): string {
  if (element.ns !== MATH_NS) return "";
  const props = childM(element, `${element.local}Pr`);
  switch (element.local) {
    case "r":
      return run(element, state);
    case "f": {
      const type = props === undefined ? undefined : valM(childM(props, "type"));
      const num = group(arg(element, "num", state));
      const den = group(arg(element, "den", state));
      if (type === "noBar") return `\\binom${num}${den}`;
      if (type === "lin" || type === "skw") return `${num}/${den}`;
      return `\\frac${num}${den}`;
    }
    case "sSup":
      return `${group(arg(element, "e", state))}^${group(arg(element, "sup", state))}`;
    case "sSub":
      return `${group(arg(element, "e", state))}_${group(arg(element, "sub", state))}`;
    case "sSubSup":
      return (
        `${group(arg(element, "e", state))}_${group(arg(element, "sub", state))}` +
        `^${group(arg(element, "sup", state))}`
      );
    case "sPre":
      return (
        `{}_${group(arg(element, "sub", state))}^${group(arg(element, "sup", state))}` +
        group(arg(element, "e", state))
      );
    case "rad": {
      const hidden = props !== undefined && flag(childM(props, "degHide"));
      const degree = hidden ? "" : arg(element, "deg", state);
      const body = group(arg(element, "e", state));
      return degree === "" ? `\\sqrt${body}` : `\\sqrt[${degree}]${body}`;
    }
    case "nary": {
      const chr = chrOf(props, 0x222b) ?? 0x222b;
      const kind = NARY[chr] ?? { command: SYMBOLS[chr]?.trim() ?? "\\int", integral: false };
      const limits = props === undefined ? undefined : valM(childM(props, "limLoc"));
      const subHidden = props !== undefined && flag(childM(props, "subHide"));
      const supHidden = props !== undefined && flag(childM(props, "supHide"));
      const sub = subHidden ? "" : arg(element, "sub", state);
      const sup = supHidden ? "" : arg(element, "sup", state);
      let out = kind.command;
      if (limits === "undOvr" && kind.integral && (sub !== "" || sup !== "")) out += "\\limits";
      if (limits === "subSup" && !kind.integral && (sub !== "" || sup !== "")) {
        out += "\\nolimits";
      }
      if (sub !== "") out += `_${group(sub)}`;
      if (sup !== "") out += `^${group(sup)}`;
      return `${out} ${group(arg(element, "e", state))}`;
    }
    case "d": {
      const begin = delimiter(chrOf(props, 0x28, "begChr"), true);
      const end = delimiter(chrOf(props, 0x29, "endChr"), false);
      const separator = chrOf(props, 0x7c, "sepChr");
      const cells = elementsOf(element).filter((c) => isM(c, "e"));
      // Word writes `\binom` as a fraction without a bar inside round brackets.
      const only = cells.length === 1 ? elementsOf(cells[0]!) : [];
      const fraction = only.length === 1 && isM(only[0]!, "f") ? only[0]! : undefined;
      const fractionProps = fraction === undefined ? undefined : childM(fraction, "fPr");
      const fractionType =
        fractionProps === undefined ? undefined : valM(childM(fractionProps, "type"));
      if (begin === "(" && end === ")" && fractionType === "noBar")
        return children(cells[0]!, state);
      const parts = cells.map((c) => children(c, state));
      const glue =
        separator === null
          ? " "
          : separator === 0x2c || separator === 0x3b
            ? `${separator === 0x2c ? "," : ";"} `
            : ` \\middle${DELIMITERS[separator] ?? "|"} `;
      return `\\left${begin} ${parts.join(glue)} \\right${end}`;
    }
    case "func": {
      const name = arg(element, "fName", state);
      const plain = name
        .replace(/^\\mathrm\{(.*)\}$/u, "$1")
        .replace(/^\\/u, "")
        .trim();
      const head = FUNCTIONS.has(plain)
        ? `\\${plain}`
        : name.startsWith("\\text{") || name === ""
          ? name
          : `\\operatorname{${plain}}`;
      return `${head} ${group(arg(element, "e", state))}`;
    }
    case "acc": {
      const chr = chrOf(props, 0x302);
      const body = group(arg(element, "e", state));
      const command = chr === null ? undefined : ACCENTS[chr];
      if (command !== undefined) return command + body;
      const raw = valM(props === undefined ? undefined : childM(props, "chr")) ?? "";
      return `\\overset${group(mathText(raw, state))}${body}`;
    }
    case "bar": {
      const position = props === undefined ? undefined : valM(childM(props, "pos"));
      const body = group(arg(element, "e", state));
      return position === "top" ? `\\overline${body}` : `\\underline${body}`;
    }
    case "groupChr": {
      const chr = chrOf(props, 0x23df);
      const position = props === undefined ? undefined : valM(childM(props, "pos"));
      const body = group(arg(element, "e", state));
      if (chr === 0x23de || (chr !== 0x23df && position === "top")) {
        return `\\overbrace${body}`;
      }
      return `\\underbrace${body}`;
    }
    case "borderBox":
      return `\\boxed${group(arg(element, "e", state))}`;
    case "box":
    case "e":
    case "num":
    case "den":
    case "sub":
    case "sup":
    case "deg":
    case "lim":
    case "fName":
    case "oMath":
      return children(element, state);
    case "phant": {
      const shown = props === undefined ? undefined : childM(props, "show");
      const body = arg(element, "e", state);
      return shown !== undefined && !flag(shown) ? `\\phantom${group(body)}` : body;
    }
    case "limLow": {
      const base = arg(element, "e", state);
      const limit = arg(element, "lim", state);
      const plain = base
        .replace(/^\\mathrm\{(.*)\}$/u, "$1")
        .replace(/^\\/u, "")
        .trim();
      if (limit.trim() === "") return base;
      if (limit === "\\_") return `\\underline${group(base)}`;
      return FUNCTIONS.has(plain)
        ? `\\${plain}_${group(limit)}`
        : `\\underset${group(limit)}${group(base)}`;
    }
    case "limUpp": {
      const base = arg(element, "e", state);
      const limit = arg(element, "lim", state);
      if (limit.trim() === "") return base;
      if (rawText(element, "lim").codePointAt(0) === 0x203e) return `\\overline${group(base)}`;
      return `\\overset${group(limit)}${group(base)}`;
    }
    case "m": {
      const rows = elementsOf(element)
        .filter((c) => isM(c, "mr"))
        .map((row) =>
          elementsOf(row)
            .filter((c) => isM(c, "e"))
            .map((cell) => children(cell, state))
            .join(" & "),
        );
      return `\\begin{matrix} ${rows.join(" \\\\ ")} \\end{matrix}`;
    }
    case "eqArr": {
      const rows = elementsOf(element)
        .filter((c) => isM(c, "e"))
        .map((c) => children(c, { depth: state.depth, align: true }));
      return `\\begin{aligned} ${rows.join(" \\\\ ")} \\end{aligned}`;
    }
    case "oMathPara":
      return elementsOf(element)
        .filter((c) => isM(c, "oMath"))
        .map((c) => children(c, state))
        .join(" ");
    default:
      // A property element carries no text; any other unknown element is read through.
      return element.local.endsWith("Pr") || element.local === "ctrlPr"
        ? ""
        : children(element, state);
  }
}

/**
 * The LaTeX of one `m:oMath`, or `null` when it is empty or larger than the bounds (the caller
 * then counts the equation as left out). The same input always gives the same text.
 */
export function ommlToTex(oMath: XmlElement): string | null {
  try {
    const tex = children(oMath, { depth: 0, align: false })
      .replace(/[ \t\r\n]+/gu, " ")
      .replace(/ +([}\]])/gu, "$1")
      .trim();
    return tex === "" || tex.length > OMML_MAX_TEX_LENGTH ? null : tex;
  } catch (error) {
    if (error instanceof TooBig) return null;
    throw error;
  }
}
