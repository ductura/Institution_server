// @vitest-environment node
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { canonicalizeJcs, MAX_DOCUMENT_SNAPSHOT_BYTES } from "../../domain/index.ts";

import { claimHolds } from "./edit-steps-v4-replayer.ts";
import { LACKED_BY_CLIENTS, olderRemovedRangeForms } from "./edit-steps-v4-rules.ts";

/** Every group of fields any client's schema has ever lacked: a new one is here by itself. */
const GROUPS = [...new Set(Object.values(LACKED_BY_CLIENTS).flat(2))];
const TYPES = [...new Set(GROUPS.flatMap(([types]) => types))];
const TEXT = "TEXT";

/** A range with one node of each type, every field of every group empty, without `lacked`. */
const rangeWithout = (lacked: (typeof GROUPS)[number][]) =>
  canonicalizeJcs({
    content: TYPES.map((type) => {
      const fields = GROUPS.filter((group) => !lacked.includes(group) && group[0].includes(type))
        .flatMap(([, names]) => names)
        .map((name) => [name, null] as const);
      return {
        attrs: Object.fromEntries(fields),
        ...(type === "paragraph" ? { content: [{ text: TEXT, type: "text" }] } : {}),
        type,
      };
    }),
  });

/** The text of the largest range a document can hold. */
const LARGEST = "a".repeat(MAX_DOCUMENT_SNAPSHOT_BYTES - rangeWithout([]).length);
const sized = (range: string, text: string) => range.replace(TEXT, text);
const rangeOf = (text: string) => sized(rangeWithout([]), text);

const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

/** The claim as the replayer runs it; `parts` is where other requests get a turn. */
const check = (canonical: string, recorded: string) => {
  const run = claimHolds(5, { canonical, recorded });
  let parts = 0;
  let next = run.next();
  while (!next.done) {
    parts += 1;
    next = run.next();
  }
  return { holds: next.value, parts };
};

describe("the forms of a removed range", () => {
  it("does not grow past its ceiling without a decision", () => {
    // Another independent group doubles this: list it with the newest fields instead.
    expect([...olderRemovedRangeForms(5, rangeOf("a"))].length).toBeLessThanOrEqual(831);
  });

  // The list holds the schema of every client: the web editor, today's and
  // earlier, and the import of a Studio document.
  it.each([4, 5] as const)(
    "accepts the record of every client's schema at the largest length (v%i)",
    (version) => {
      const range = rangeOf(LARGEST);
      const accepted = new Set([sha256(range)]);
      for (const form of olderRemovedRangeForms(version, range)) accepted.add(sha256(form));

      const refused = LACKED_BY_CLIENTS[version].filter(
        (lacked) => !accepted.has(sha256(sized(rangeWithout([...lacked]), LARGEST))),
      );
      expect(refused).toEqual([]);
    },
    120_000,
  );

  it("refuses a wrong record of a very large deletion after a bounded number of parts", () => {
    const range = rangeOf(LARGEST);

    expect(check(range, sha256(range))).toEqual({ holds: true, parts: 1 });
    const wrong = check(range, "f".repeat(64));
    expect(wrong.holds).toBe(false);
    // One part for each form and one for the range as it is.
    expect(wrong.parts).toBeLessThanOrEqual(832);
  }, 120_000);
});
