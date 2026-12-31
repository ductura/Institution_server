import { fc, test } from "@fast-check/vitest";
import { expect } from "vitest";

import { findOwnReuse, OWN_REUSE_MIN_WORDS } from "./index.ts";

const text = fc
  .array(fc.constantFrom("more", "vjetar", "otok"), { maxLength: 40 })
  .map((words) => words.join(" "));
const texts = fc.array(text, { maxLength: 3 });
// Half of the pairs share a block, so that there is something to find.
const pairs = fc.oneof(
  fc.tuple(texts, texts),
  fc.tuple(texts, texts, text).map(
    ([a, b, both]) =>
      [
        [...a, both],
        [both, ...b],
      ] as const,
  ),
);

const windowsOf = (block: string) =>
  [...block.matchAll(/\p{L}+/gu)].flatMap((word, i, all) => {
    const last = all[i + OWN_REUSE_MIN_WORDS - 1];
    return last === undefined
      ? []
      : [{ start: word.index, text: block.slice(word.index, last.index + last[0].length) }];
  });

test.prop([pairs])(
  "every place is a repetition, and every repetition is in a place",
  ([current, earlier]) => {
    const result = findOwnReuse(current, earlier);
    if (result.status !== "ok") throw new Error(result.status);
    let after = { block: 0, end: 0 };
    for (const place of result.places) {
      const { block, start, end } = place.current;
      const same = current[block]!.slice(start, end);
      expect(earlier[place.earlier.block]!.slice(place.earlier.start, place.earlier.end)).toBe(
        same,
      );
      expect(same.split(" ").length).toBeGreaterThanOrEqual(OWN_REUSE_MIN_WORDS);
      expect(block > after.block || (block === after.block && start >= after.end)).toBe(true);
      after = { block, end };
    }
    const known = new Set(
      earlier.flatMap((block) => windowsOf(block).map((window) => window.text)),
    );
    for (const [index, block] of current.entries()) {
      for (const { start, text: window } of windowsOf(block)) {
        const covered = result.places.some(
          ({ current: span }) => span.block === index && span.start <= start && start < span.end,
        );
        if (known.has(window)) expect(covered).toBe(true);
      }
    }
  },
);
