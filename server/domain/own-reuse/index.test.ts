import { describe, expect, it } from "vitest";

import { findOwnReuse, OWN_REUSE_MAX_PLACES, OWN_REUSE_MAX_WORDS } from "./index.ts";

const words = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${prefix}${i}`).join(" ");
/** The texts of the places, from both sides. */
function shown(current: string[], earlier: string[]) {
  const result = findOwnReuse(current, earlier);
  if (result.status !== "ok") throw new Error(result.status);
  return result.places.map((place) => [
    current[place.current.block]!.slice(place.current.start, place.current.end),
    earlier[place.earlier.block]!.slice(place.earlier.start, place.earlier.end),
  ]);
}

describe("findOwnReuse", () => {
  it("finds a run of twelve words, and not one of eleven", () => {
    const twelve = words("riječ", 12);
    const eleven = words("riječ", 11);
    expect(shown([`Uvod ${twelve} kraj`], ["Nešto drugo", `Prije ${twelve}.`])).toEqual([
      [twelve, twelve],
    ]);
    expect(findOwnReuse([`Uvod ${eleven} kraj`], [`Prije ${eleven}.`])).toEqual({
      status: "ok",
      places: [],
      more: false,
    });
  });

  it("names the block and the offsets in the text as it is written", () => {
    const text = words("č", 12);
    expect(findOwnReuse(["", `😀 ${text}!`], [text])).toEqual({
      status: "ok",
      places: [
        {
          current: { block: 1, start: 3, end: 3 + text.length },
          earlier: { block: 0, start: 0, end: text.length },
        },
      ],
      more: false,
    });
  });

  it("case, punctuation, spacing, composition and invisible characters make no difference", () => {
    const plain = "Šuma je u jesen tiha i puna boja koje se polako gase";
    const other =
      "S\u030Cuma, JE   u je\u00ADsen „tiha”;\ni pu\u200Bna boja: koje se polako (gase)";
    expect(shown([other], [plain])).toEqual([[other.slice(0, -1), plain]]);
  });

  it("a place never crosses from one block to the next, in either text", () => {
    const [first, second] = [words("a", 8), words("b", 8)];
    expect(shown([`${first} ${second}`], [first, second])).toEqual([]);
    expect(shown([first, second], [`${first} ${second}`])).toEqual([]);
  });

  it("takes the longest repetition of the earlier text and goes on after it", () => {
    const start = words("a", 12);
    const longer = `${start} ${words("b", 5)}`;
    const next = words("c", 12);
    expect(shown([`${longer} ${next}`], [start, longer, next])).toEqual([
      [longer, longer],
      [next, next],
    ]);
  });

  it("the same words in another order are not a place", () => {
    const list = words("a", 24).split(" ");
    expect(shown([list.join(" ")], [[...list].reverse().join(" ")])).toEqual([]);
  });

  it("empty texts have no places", () => {
    expect(shown([], [])).toEqual([]);
    expect(shown([""], [words("a", 20)])).toEqual([]);
  });

  it("says that there are more places than it returns", () => {
    const blocks = (count: number) => Array.from({ length: count }, (_, i) => words(`b${i}x`, 12));
    const full = findOwnReuse(blocks(OWN_REUSE_MAX_PLACES), blocks(OWN_REUSE_MAX_PLACES));
    expect(full).toMatchObject({ status: "ok", more: false });
    const over = findOwnReuse(blocks(OWN_REUSE_MAX_PLACES + 1), blocks(OWN_REUSE_MAX_PLACES + 1));
    expect(over).toMatchObject({ status: "ok", more: true });
    expect(over.status === "ok" && over.places).toHaveLength(OWN_REUSE_MAX_PLACES);
  });

  it("a text over the limit of words is not compared, on either side", () => {
    const most = "a ".repeat(OWN_REUSE_MAX_WORDS);
    // One word repeated is the worst case for the search too.
    expect(findOwnReuse([most], [most])).toMatchObject({ status: "ok" });
    expect(findOwnReuse([`${most}a`], ["a"])).toEqual({ status: "too_large" });
    expect(findOwnReuse(["a"], [`${most}a`])).toEqual({ status: "too_large" });
  });
});
