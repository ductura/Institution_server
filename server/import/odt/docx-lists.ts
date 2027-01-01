// The lists of an ODT as the numbering part of a DOCX in memory (to-docx-tree.ts): a text:list-style
// becomes an abstract numbering, every list one numbering of it. An ODT list starts again from its
// first number unless it says it goes on, so each gets its own numbering id.
import { attributeOf, elementsOf, type XmlElement } from "../docx/index.ts";

import { STYLE_NS, TEXT_NS } from "./convert.ts";
import { is, w, wholeOf } from "./docx-look.ts";

/** Word has nine levels; a deeper list stays on the last. */
const MAX_LEVEL = 8;
const FORMATS: ReadonlyMap<string, string> = new Map([
  ["1", "decimal"],
  ["a", "lowerLetter"],
  ["A", "upperLetter"],
  ["i", "lowerRoman"],
  ["I", "upperRoman"],
]);

/** Where a list stands: its style, its level from 0 and its numbering, which an item may change. */
export type ListPlace = { readonly style: string; readonly level: number; id: number };

function levelOf(definition: XmlElement, index: number): XmlElement {
  const said = (name: string) => attributeOf(definition, STYLE_NS, name) ?? "";
  const level = (format: string, text: string) =>
    w("lvl", { ilvl: index }, [
      w("start", { val: wholeOf(definition, TEXT_NS, "start-value", 1, 1_000_000) }),
      w("numFmt", { val: format }),
      w("lvlText", { val: text }),
    ]);
  if (!is(definition, TEXT_NS, "list-level-style-number"))
    return level("bullet", attributeOf(definition, TEXT_NS, "bullet-char") ?? "•");
  const format = FORMATS.get(said("num-format"));
  if (format === undefined) return level("none", "");
  const shown = Math.max(1, wholeOf(definition, TEXT_NS, "display-levels", 1, index + 1));
  const numbers = Array.from({ length: shown }, (_, i) => `%${index + 2 - shown + i}`).join(".");
  return level(format, `${said("num-prefix")}${numbers}${said("num-suffix")}`);
}

export function createOdtLists(styles: ReadonlyMap<string, XmlElement>) {
  const abstracts = new Map<string, { readonly id: number; readonly element: XmlElement }>();
  const numbers: XmlElement[] = [];
  /** The last list of each style at the top level, and every list by its xml:id. */
  const last = new Map<string, number>();
  const named = new Map<string, number>();

  const abstractOf = (style: string): number => {
    let found = abstracts.get(style);
    if (found === undefined) {
      const levels = (styles.has(style) ? elementsOf(styles.get(style)!) : []).flatMap(
        (definition) => {
          const level = wholeOf(definition, TEXT_NS, "level", 0, 99);
          return level < 1 || level > MAX_LEVEL + 1 ? [] : [levelOf(definition, level - 1)];
        },
      );
      // A list without a style of its own is a list of bullets, as the v2 reader has it.
      const plain = Array.from({ length: MAX_LEVEL + 1 }, (_, i) =>
        w("lvl", { ilvl: i }, [w("numFmt", { val: "bullet" }), w("lvlText", { val: "•" })]),
      );
      const id = abstracts.size;
      const element = w("abstractNum", { abstractNumId: id }, levels.length === 0 ? plain : levels);
      found = { id, element };
      abstracts.set(style, found);
    }
    return found.id;
  };
  const numberOf = (style: string, start?: { level: number; value: number }): number => {
    const id = numbers.length + 1;
    numbers.push(
      w("num", { numId: id }, [
        w("abstractNumId", { val: abstractOf(style) }),
        ...(start === undefined
          ? []
          : [w("lvlOverride", { ilvl: start.level }, [w("startOverride", { val: start.value })])]),
      ]),
    );
    return id;
  };

  return {
    /** A text:list; `outer` is the list it stands in. */
    open(element: XmlElement, outer: ListPlace | null): ListPlace {
      const style = attributeOf(element, TEXT_NS, "style-name") ?? outer?.style ?? "";
      const level = outer === null ? 0 : Math.min(outer.level + 1, MAX_LEVEL);
      // A list inside a list of the same style is a level of the same numbering.
      if (outer !== null && style === outer.style) return { style, level, id: outer.id };
      const before = attributeOf(element, TEXT_NS, "continue-list");
      const going =
        before !== undefined
          ? named.get(before)
          : attributeOf(element, TEXT_NS, "continue-numbering") === "true"
            ? last.get(style)
            : undefined;
      const id = going ?? numberOf(style);
      if (outer === null) last.set(style, id);
      const name = element.attributes.find(({ local }) => local === "id")?.value;
      if (name !== undefined) named.set(name, id);
      return { style, level, id };
    },
    /** A text:list-item; one with its own start goes on from it. */
    item(element: XmlElement, place: ListPlace): void {
      const value = wholeOf(element, TEXT_NS, "start-value", -1, 1_000_000);
      if (value >= 0) place.id = numberOf(place.style, { level: place.level, value });
    },
    numbering: () =>
      w("numbering", {}, [...[...abstracts.values()].map(({ element }) => element), ...numbers]),
  };
}
