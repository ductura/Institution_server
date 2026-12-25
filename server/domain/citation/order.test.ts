import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { compareInList, listComparer } from "./order.ts";

// The same file stands in Institution_front_web_chrome. Every name is invented.
const sorted = (words: readonly string[]) => [...words].sort(compareInList);

describe("the order of the list of sources", () => {
  it("is the Croatian alphabet, with dž, lj and nj as letters of their own", () => {
    const names =
      "Cvitan Czerny Čulić Ćosić Dvořák Dzeko Džaja Đurić Lukić Lynch Ljubić Mali Novak Nyman Njegoš Oreb Sarić Szabo Šimić Tomić Zorić Žanić";
    const list = names.split(" ");
    expect(sorted([...list].reverse())).toEqual(list);
  });

  it("does not count the case or the accents of other alphabets", () => {
    for (const [a, b] of [
      ["ćosić", "ĆOSIĆ"],
      ["Müller", "MULLER"],
      ["Łukasz", "lukasz"],
      ["Straße", "strasse"],
      ["Ǆaja", "džaja"],
      ["c\u030culić", "Čulić"],
      ["„Naslov”", "“naslov‟"],
      ["ko\u00adnac", "konac"],
    ] as const)
      expect(compareInList(a, b)).toBe(0);
    expect(compareInList("Dž", "DŽ")).toBe(0);
    expect(compareInList("dŽ", "dž")).toBeLessThan(0);
  });

  it("reads small, circled and wide digits and letters as the plain ones, and signs before them", () => {
    for (const [a, b] of [
      ["CO₂", "CO2"],
      ["m⁴ ½ №", "m4 1⁄2 no"],
      ["Ⅳ ⑩ ❿", "iv 10 10"],
      ["Ａ１ 𝑥 ٣ ª º", "a1 x 3 a o"],
      ["ǽ ﬁ ŀ", "ae fi l"],
      ["\ufeffNaslov", "Naslov"],
    ] as const)
      expect(compareInList(a, b)).toBe(0);
    const list = ["–", "→", "≤", "−", "☀", "😀", "0", "CO₂ u gradovima", "COVID i škole"];
    expect(sorted([...list].reverse())).toEqual([
      "–",
      "→",
      "−",
      "≤",
      "☀",
      "😀",
      "0",
      "CO₂ u gradovima",
      "COVID i škole",
    ]);
  });

  it("puts a shorter name, spaces, signs and digits first, and other alphabets after", () => {
    const list = ["", "a", "a b", "a-b", "a, b", "a3", "ab", "а", "α", "ש", "中"];
    expect(sorted([...list].reverse())).toEqual([
      "",
      "a",
      "a b",
      "a-b",
      "a, b",
      "a3",
      "ab",
      "а",
      "α",
      "ש",
      "中",
    ]);
  });

  // The printing of submitted works depends on it: a failure here means their order has changed.
  it("is the same for every pair of 5000 made-up words as when it was written", () => {
    const signs = [..."aábcčćdđžzeéijlłmnñoöpsšßtuüwxyzæøDŽLJNJČĆĐŠŽ -'.,„”–0129бвгδω"];
    let seed = 20261225;
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const words = Array.from({ length: 5000 }, () =>
      Array.from({ length: 1 + next(9) }, () => signs[next(signs.length)]).join(""),
    );
    const text = sorted(words).join("\n");
    expect(createHash("sha256").update(text).digest("hex")).toBe(
      "36016fb7f3358ac2042323398c480deb0295b68abf5841c7bbbdc963db5d5aca",
    );
  });
});

it("orders the same when it takes each text apart once", () => {
  const names = ["Čolić", "Džaja", "Colić", "CO₂", "Njirić", "Nives", "Đurić", "Čolić", "", "Ω"];
  const once = listComparer();
  for (const a of names)
    for (const b of names)
      expect(Math.sign(once(a, b)), `${a} ${b}`).toBe(Math.sign(compareInList(a, b)));
});
