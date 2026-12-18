import { fc, test } from "@fast-check/vitest";
import { describe, expect, it } from "vitest";

import { ENDINGS, foldHr, stemHr } from "./index.ts";

describe("stemHr", () => {
  it("brings the forms of one word to one stem", () => {
    const stems = (words: string[]) => new Set(words.map(stemHr));
    expect(stems(["istraživanje", "istraživanja", "istraživanju", "istraživanjem"])).toEqual(
      new Set(["istraziv"]),
    );
    expect(stems(["metoda", "metode", "metodi", "metodu", "metodom", "metodama"])).toEqual(
      new Set(["metod"]),
    );
    expect(stems(["kvalitativna", "kvalitativnih", "kvalitativnim", "kvalitativnog"])).toEqual(
      new Set(["kvalitativn"]),
    );
    expect(stems(["rezultat", "rezultati", "rezultata", "rezultatima"])).toEqual(
      new Set(["rezultat"]),
    );
  });
  it("folds the word first and leaves a stem of at least three letters", () => {
    expect(stemHr("Učenje")).toBe("ucenj");
    expect(stemHr("Đaci")).toBe("djac");
    expect(stemHr("rad")).toBe("rad");
    expect(stemHr("je")).toBe("je");
  });
  it("lists endings longest first, in folded ASCII", () => {
    expect(ENDINGS.every((e) => /^[a-z]+$/u.test(e))).toBe(true);
    expect(ENDINGS.every((e, i) => i === 0 || ENDINGS[i - 1]!.length >= e.length)).toBe(true);
  });
});

describe("stemHr properties", () => {
  test.prop([fc.string({ maxLength: 20 })])(
    "a stem is the folded word or a prefix of it with at least three letters",
    (word) => {
      const folded = foldHr(word);
      const stem = stemHr(word);
      expect(folded.startsWith(stem)).toBe(true);
      if (stem !== folded) expect(stem.length).toBeGreaterThanOrEqual(3);
    },
  );
});
