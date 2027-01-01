// The look of an ODT (styles.xml and the automatic styles of content.xml) in the words of
// WordprocessingML (ED-POB-114-SRV, 116, 117, 121): the one reader of looks, lists and own styles is
// the DOCX one (../docx), so both formats give the same document and the same bounds. A length, a
// colour or a value ODF allows and the document does not is passed on as written and refused or
// counted there. Only names of styles and their properties are read, never a target or an author.
import { MAX_TAB_STOPS } from "../../domain/index.ts";
import { attributeOf, elementsOf, W_NS, type XmlElement } from "../docx/index.ts";

import { FO_NS, OFFICE_NS, STYLE_NS, TEXT_NS } from "./convert.ts";

type Values = Readonly<Record<string, string | number>>;

/** One element of WordprocessingML; every call gives its own object. */
export const w = (
  local: string,
  values: Values = {},
  children: readonly (XmlElement | string)[] = [],
): XmlElement => ({
  ns: W_NS,
  local,
  attributes: Object.entries(values).map(([name, value]) => ({
    ns: W_NS,
    local: name,
    value: String(value),
  })),
  children: [...children],
});

export const is = (element: XmlElement, ns: string, local: string) =>
  element.ns === ns && element.local === local;
export const childOf = (element: XmlElement | undefined, ns: string, local: string) =>
  element === undefined ? undefined : elementsOf(element).find((child) => is(child, ns, local));

/** A whole number of an attribute within `max`, else `otherwise`. */
export function wholeOf(
  element: XmlElement,
  ns: string,
  local: string,
  otherwise: number,
  max: number,
): number {
  const value = attributeOf(element, ns, local);
  return value !== undefined && /^[0-9]{1,9}$/u.test(value)
    ? Math.min(Number(value), max)
    : otherwise;
}

const TWIPS: Readonly<Record<string, number>> = {
  in: 1440,
  cm: 1440 / 2.54,
  mm: 144 / 2.54,
  pt: 20,
  pc: 240,
  px: 15,
};

/** A length of ODF in twips; a percentage, a font unit or no length is not said. */
function twipsOf(value: string | undefined): number | undefined {
  const [, number, unit] =
    /^(-?[0-9]{0,6}(?:\.[0-9]{1,9})?)(in|cm|mm|pt|pc|px)$/u.exec(value ?? "") ?? [];
  if (number === undefined || unit === undefined || !/[0-9]/u.test(number)) return undefined;
  return Math.round(Number(number) * TWIPS[unit]!) + 0;
}

const hexOf = (value: string | undefined) => /^#([0-9a-fA-F]{6})$/u.exec(value ?? "")?.[1];

/** The properties of one kind a style sets, by name; a later set of the chain wins. */
type Props = ReadonlyMap<string, string>;
type Tab = { readonly position: number; readonly kind: string; readonly leader: string };
type Look = {
  readonly paragraph: Props;
  readonly text: Props;
  /** The stops the style writes, from its own left margin; undefined where it writes none. */
  readonly tabs: readonly Tab[] | undefined;
};
const NO_LOOK: Look = { paragraph: new Map(), text: new Map(), tabs: undefined };

/** The properties read below and no other: a style is copied for every span that names it. */
const READ: ReadonlySet<string> = new Set([
  ...["", "-top", "-right", "-bottom", "-left"].flatMap((side) => [
    `margin${side}`,
    `border${side}`,
  ]),
  "background-color",
  "break-after",
  "break-before",
  "color",
  "font-size",
  "font-style",
  "font-variant",
  "font-weight",
  "keep-together",
  "keep-with-next",
  "letter-spacing",
  "line-height",
  "line-height-at-least",
  "orphans",
  "text-align",
  "text-indent",
  "text-line-through-style",
  "text-line-through-type",
  "text-position",
  "text-transform",
  "text-underline-color",
  "text-underline-style",
  "text-underline-type",
  "use-window-font-color",
  "widows",
]);

function propsOf(element: XmlElement | undefined): Props {
  const props = new Map<string, string>();
  for (const { ns, local, value } of element?.attributes ?? [])
    if (ns === TEXT_NS ? local === "display" : (ns === FO_NS || ns === STYLE_NS) && READ.has(local))
      props.set(local, value);
  return props;
}

const TAB_KINDS: ReadonlyMap<string, string> = new Map([
  ["center", "center"],
  ["right", "right"],
  ["char", "decimal"],
]);

/** The nearest stops, no more than the document keeps: every paragraph of the style repeats them. */
function tabsOf(properties: XmlElement | undefined): readonly Tab[] | undefined {
  const list = childOf(properties, STYLE_NS, "tab-stops");
  if (list === undefined) return undefined;
  const stops = elementsOf(list).flatMap((stop) => {
    const position = twipsOf(attributeOf(stop, STYLE_NS, "position"));
    if (!is(stop, STYLE_NS, "tab-stop") || position === undefined) return [];
    const line = attributeOf(stop, STYLE_NS, "leader-style") ?? "none";
    const char = attributeOf(stop, STYLE_NS, "leader-text");
    const leader =
      line === "none"
        ? "none"
        : line === "dotted" || char === "."
          ? "dot"
          : line === "solid" || char === "_"
            ? "underscore"
            : "hyphen";
    return [
      {
        position,
        kind: TAB_KINDS.get(attributeOf(stop, STYLE_NS, "type") ?? "") ?? "left",
        leader,
      },
    ];
  });
  return stops.toSorted((a, b) => a.position - b.position).slice(0, MAX_TAB_STOPS);
}

const lookOf = (style: XmlElement): Look => {
  const properties = childOf(style, STYLE_NS, "paragraph-properties");
  return {
    paragraph: propsOf(properties),
    text: propsOf(childOf(style, STYLE_NS, "text-properties")),
    tabs: tabsOf(properties),
  };
};

const SIDES = ["top", "right", "bottom", "left"] as const;
const LINES: ReadonlyMap<string, string> = new Map([
  ["solid", "single"],
  ["double", "double"],
  ["dotted", "dotted"],
  ["dashed", "dashed"],
  ["none", "none"],
  ["hidden", "none"],
]);

function borderOf(value: string, side: string): XmlElement {
  const words = value.trim().split(/\s+/u);
  const line = words.map((word) => LINES.get(word)).find((found) => found !== undefined) ?? "none";
  const width = words.map(twipsOf).find((found) => found !== undefined);
  const color = words.map(hexOf).find((found) => found !== undefined);
  return w(side, {
    val: line,
    ...(line === "none" || width === undefined ? {} : { sz: Math.round(width / 2.5) }),
    ...(color === undefined ? {} : { color }),
  });
}

const ALIGN: ReadonlyMap<string, string> = new Map([
  ["start", "left"],
  ["left", "left"],
  ["center", "center"],
  ["end", "right"],
  ["right", "right"],
  ["justify", "both"],
]);

const onOff = (name: string, value: string | undefined, on: string): XmlElement[] =>
  value === undefined ? [] : [w(name, { val: value === on ? "1" : "0" })];

const defined = (values: Record<string, number | string | undefined>): Values =>
  Object.fromEntries(
    Object.entries(values).filter(
      (pair): pair is [string, number | string] => pair[1] !== undefined,
    ),
  );
const some = (name: string, values: Record<string, number | string | undefined>): XmlElement[] => {
  const said = defined(values);
  return Object.keys(said).length === 0 ? [] : [w(name, said)];
};

/** The children of w:pPr for the properties a style or a paragraph sets itself. */
function paragraphProps({ paragraph }: Look): XmlElement[] {
  const length = (name: string) => twipsOf(paragraph.get(name) ?? undefined);
  const margin = twipsOf(paragraph.get("margin"));
  const first = length("text-indent");
  const line = paragraph.get("line-height");
  const percent = /^([0-9]{1,4}(?:\.[0-9]+)?)%$/u.exec(line ?? "")?.[1];
  const exact = twipsOf(line) ?? length("line-height-at-least");
  const lines =
    percent !== undefined || line === "normal"
      ? { line: Math.round(Number(percent ?? 100) * 2.4), lineRule: "auto" }
      : exact === undefined
        ? {}
        : { line: exact, lineRule: "exact" };
  const borders = SIDES.flatMap((side) => {
    const value = paragraph.get(`border-${side}`) ?? paragraph.get("border");
    return value === undefined ? [] : [borderOf(value, side)];
  });
  const fill = paragraph.get("background-color");
  const breaks = paragraph.get("break-before");
  const widows = paragraph.get("widows") ?? paragraph.get("orphans");
  const align = ALIGN.get(paragraph.get("text-align") ?? "");
  return [
    ...onOff("keepNext", paragraph.get("keep-with-next"), "always"),
    ...onOff("keepLines", paragraph.get("keep-together"), "always"),
    ...onOff("pageBreakBefore", breaks, "page"),
    ...(widows === undefined ? [] : [w("widowControl", { val: widows === "0" ? "0" : "1" })]),
    ...(borders.length === 0 ? [] : [w("pBdr", {}, borders)]),
    ...(fill === undefined ? [] : [w("shd", { val: "clear", fill: hexOf(fill) ?? "auto" })]),
    ...some("spacing", {
      before: length("margin-top") ?? margin,
      after: length("margin-bottom") ?? margin,
      ...lines,
    }),
    ...some("ind", {
      left: length("margin-left") ?? margin,
      right: length("margin-right") ?? margin,
      ...(first === undefined ? {} : first < 0 ? { hanging: -first } : { firstLine: first }),
    }),
    ...(align === undefined ? [] : [w("jc", { val: align })]),
  ];
}

const UNDERLINES: ReadonlyMap<string, string> = new Map([
  ["none", "none"],
  ["solid", "single"],
  ["dotted", "dotted"],
  ["wave", "wave"],
]);

/** The children of w:rPr; in a link its own line is not the writer's underline. */
function textProps(text: Props, inLink = false): XmlElement[] {
  const weight = text.get("font-weight");
  const position = text.get("text-position")?.trim().split(/\s+/u)[0];
  const raised =
    position === "super" || Number.parseFloat(position ?? "") > 0
      ? "superscript"
      : position === "sub" || Number.parseFloat(position ?? "") < 0
        ? "subscript"
        : "baseline";
  const fontColor =
    text.get("use-window-font-color") === "true" ? "auto" : hexOf(text.get("color"));
  const marker = text.get("background-color");
  const strike = text.get("text-line-through-style") ?? text.get("text-line-through-type");
  const spacing = text.get("letter-spacing");
  const twips = spacing === "normal" ? 0 : twipsOf(spacing);
  const size = /^([0-9]{1,3}(?:\.[0-9]+)?)pt$/u.exec(text.get("font-size") ?? "")?.[1];
  const under = text.get("text-underline-style");
  const underline =
    under !== undefined && under !== "none" && text.get("text-underline-type") === "double"
      ? "double"
      : under === undefined
        ? undefined
        : (UNDERLINES.get(under) ?? "dash");
  const plain = underline === "single" && hexOf(text.get("text-underline-color")) === undefined;
  return [
    ...(weight === undefined
      ? []
      : [w("b", { val: weight === "bold" || Number(weight) >= 600 ? "1" : "0" })]),
    ...onOff(
      "i",
      text.get("font-style") === "oblique" ? "italic" : text.get("font-style"),
      "italic",
    ),
    ...onOff("caps", text.get("text-transform"), "uppercase"),
    ...onOff("smallCaps", text.get("font-variant"), "small-caps"),
    ...(strike === undefined
      ? []
      : text.get("text-line-through-type") === "double"
        ? [w("dstrike")]
        : [w("strike", { val: strike === "none" ? "0" : "1" })]),
    ...onOff("vanish", text.get("display"), "none"),
    ...some("color", { val: fontColor }),
    ...some("spacing", { val: twips }),
    ...some("sz", { val: size === undefined ? undefined : Math.round(Number(size) * 2) }),
    ...(underline === undefined || (inLink && plain)
      ? []
      : [w("u", defined({ val: underline, color: hexOf(text.get("text-underline-color")) }))]),
    ...(marker === undefined ? [] : [w("shd", { val: "clear", fill: hexOf(marker) ?? "auto" })]),
    ...(position === undefined ? [] : [w("vertAlign", { val: raised })]),
  ];
}

/**
 * The paragraph styles every office program brings itself, by the ODF name (LibreOffice and our
 * export). ODF does not say which style is the writer's own, so a name outside this list is.
 */
const BUILT_IN =
  /^(?:Standard|Normal(?:_20_.*)?|Default(?:_20_.*)?|Text(?:_20_body(?:_20_.*)?)?|(?:First|Hanging)(?:_20_line)?_20_indent|List(?:_20_.*)?|Numbering(?:_20_.*)?|Heading(?:_20_.*)?|Title|Subtitle|Quotations|Caption|Illustration|Figure|Drawing|Table(?:_20_.*)?|Frame_20_contents|Footnote(?:_20_.*)?|Endnote(?:_20_.*)?|Header(?:_20_.*)?|Footer(?:_20_.*)?|Comment|Index(?:_20_.*)?|Contents(?:_20_.*)?|.*_20_(?:Index|Heading)(?:_20_[0-9]+)?|Bibliography(?:_20_.*)?|Salutation|Signature|Addressee|Sender|Marginalia|Appendix|Preformatted_20_Text|Horizontal_20_Line|Definition_20_(?:Term|Description))$/u;

/** The DOCX id of the styles its reader knows by id. */
const KNOWN_IDS: ReadonlyMap<string, string> = new Map([
  ["Horizontal_20_Line", "HorizontalLine"],
  ["Definition_20_Term", "DefinitionTerm"],
  ["Definition_20_Description", "DefinitionDescription"],
]);
const KNOWN_NAMES: ReadonlyMap<string, string> = new Map([
  ["Standard", "Normal"],
  ["Quotations", "Quote"],
]);
const nameOf = (style: XmlElement) => attributeOf(style, STYLE_NS, "name");
const idOf = (name: string) => KNOWN_IDS.get(name) ?? name;
const MAX_STYLE_CHAIN = 20;

export type OdtLook = ReturnType<typeof readLook>;

/** `content` is content.xml, `common` styles.xml or null without one. */
export function readLook(content: XmlElement, common: XmlElement | null) {
  const paragraphs = new Map<string, XmlElement>();
  const automatic = new Map<string, XmlElement>();
  const texts = new Map<string, XmlElement>();
  const lists = new Map<string, XmlElement>();
  const read = (holder: XmlElement | undefined, into: Map<string, XmlElement>) => {
    for (const style of holder === undefined ? [] : elementsOf(holder)) {
      const name = nameOf(style);
      if (name === undefined) continue;
      if (is(style, TEXT_NS, "list-style")) lists.set(name, style);
      if (!is(style, STYLE_NS, "style")) continue;
      const family = attributeOf(style, STYLE_NS, "family");
      if (family === "paragraph") into.set(name, style);
      if (family === "text") texts.set(name, style);
    }
  };
  read(childOf(common ?? undefined, OFFICE_NS, "styles"), paragraphs);
  read(childOf(content, OFFICE_NS, "automatic-styles"), automatic);

  const looks = new Map<XmlElement, Look>();
  const ownLook = (style: XmlElement | undefined): Look => {
    if (style === undefined) return NO_LOOK;
    let look = looks.get(style);
    if (look === undefined) looks.set(style, (look = lookOf(style)));
    return look;
  };
  const parentOf = (style: XmlElement) => attributeOf(style, STYLE_NS, "parent-style-name");

  /** The first thing `pick` finds on a common style or on those it is based on. */
  const inherited = <Found>(
    name: string | undefined,
    pick: (look: Look) => Found | undefined,
  ): Found | undefined => {
    let style = name === undefined ? undefined : paragraphs.get(name);
    for (let step = 0; style !== undefined && step < MAX_STYLE_CHAIN; step += 1) {
      const found = pick(ownLook(style));
      if (found !== undefined) return found;
      style = paragraphs.get(parentOf(style) ?? "");
    }
    return undefined;
  };
  const leftOf = (look: Look) =>
    twipsOf(look.paragraph.get("margin-left") ?? look.paragraph.get("margin"));

  /** The stops of `look` over the style `parent`, measured from the edge of the text. */
  const stopsOf = (look: Look, parent: string | undefined): readonly Tab[] => {
    const left = leftOf(look) ?? inherited(parent, leftOf) ?? 0;
    const tabs = look.tabs ?? inherited(parent, (one) => one.tabs) ?? [];
    return tabs.map((tab) => ({ ...tab, position: tab.position + left }));
  };
  /**
   * The stops of ODF replace those of the style, the stops of Word add to them: what the style has
   * and `look` does not is cleared, and nothing is said where both are the same.
   */
  const tabProps = (look: Look, parent: string | undefined): XmlElement[] => {
    if (look.tabs === undefined && leftOf(look) === undefined) return [];
    const own = stopsOf(look, parent);
    const under = stopsOf(NO_LOOK, parent);
    const key = (tab: Tab) => `${tab.position} ${tab.kind} ${tab.leader}`;
    const known = new Set(under.map(key));
    const kept = new Set(own.map(({ position }) => position));
    const changes = [
      ...under
        .filter((tab) => !kept.has(tab.position))
        .map((tab) => w("tab", { val: "clear", pos: tab.position })),
      ...own
        .filter((tab) => !known.has(key(tab)))
        .map((tab) => w("tab", { val: tab.kind, pos: tab.position, leader: tab.leader })),
    ];
    return changes.length === 0 ? [] : [w("tabs", {}, changes)];
  };

  const styles = w(
    "styles",
    {},
    [...paragraphs].map(([name, style]) => {
      const look = ownLook(style);
      const parent = parentOf(style);
      const own = !BUILT_IN.test(name);
      const shown = KNOWN_NAMES.get(name) ?? attributeOf(style, STYLE_NS, "display-name") ?? name;
      return w(
        "style",
        {
          type: "paragraph",
          styleId: idOf(name),
          ...(own ? { customStyle: "1" } : {}),
          ...(name === "Standard" ? { default: "1" } : {}),
        },
        [
          w("name", { val: shown.replace(/_20_/gu, " ") }),
          ...(parent === undefined ? [] : [w("basedOn", { val: idOf(parent) })]),
          w("pPr", {}, [...paragraphProps(look), ...tabProps(look, parent)]),
          w("rPr", {}, textProps(look.text)),
        ],
      );
    }),
  );

  /** The text properties of a common or automatic text style, its parents first. */
  const textLooks = new Map<string, Props>();
  const textLook = (name: string): Props => {
    const known = textLooks.get(name);
    if (known !== undefined) return known;
    const chain: Props[] = [];
    let style = texts.get(name);
    for (let step = 0; style !== undefined && step < MAX_STYLE_CHAIN; step += 1) {
      chain.unshift(ownLook(style).text);
      style = texts.get(parentOf(style) ?? "");
    }
    const look = new Map(chain.flatMap((props) => [...props]));
    textLooks.set(name, look);
    return look;
  };

  return {
    styles,
    lists,
    /** What one paragraph says: the style it names, its own w:pPr children and text properties. */
    paragraph(name: string | undefined) {
      const style = name === undefined ? undefined : automatic.get(name);
      const named = style === undefined ? name : parentOf(style);
      const look = ownLook(style);
      const page =
        style === undefined ? undefined : attributeOf(style, STYLE_NS, "master-page-name");
      return {
        named,
        props: [
          ...(named === undefined || named === "Standard"
            ? []
            : [w("pStyle", { val: idOf(named) })]),
          ...paragraphProps(look),
          ...tabProps(look, named),
        ],
        /** A new page style starts a new page (ODF 1.3, 19.509), also without a break. */
        newPage: page !== undefined && page !== "" && !look.paragraph.has("break-before"),
        breakAfter: look.paragraph.get("break-after") === "page",
        text: look.text,
      };
    },
    /** `under` with the properties of the text style `name` over it. */
    textOver: (under: Props, name: string | undefined): Props => {
      const look = name === undefined ? undefined : textLook(name);
      return look === undefined || look.size === 0 ? under : new Map([...under, ...look]);
    },
    textProps,
  };
}
