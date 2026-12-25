// @vitest-environment node
import { createHash } from "node:crypto";

import { fc, test } from "@fast-check/vitest";
import { describe, expect, it, vi } from "vitest";

import { canonicalizeJcs, type JcsJsonValue } from "../../domain/index.ts";

import {
  documentOf,
  EDIT_KINDS,
  errorOf,
  eventOf,
  STARTS,
  stepsOf,
  VERSIONS,
  withDocument,
  type Edit,
  type State,
  type Version,
} from "./edit-steps-random-edits.fixture.ts";

vi.setConfig({ testTimeout: 120_000 });

/**
 * IP-17 B: replay keeps the text of the blocks an event did not touch. It must
 * give the same document hash after every event, and the same refusal at the
 * same place, as a replay that reads the whole document each time. Synthetic
 * only.
 */

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
/** The same state in new objects: nothing kept about its blocks applies to it. */
const unknownCopy = (state: State): State => {
  const doc = documentOf(state);
  return withDocument(state, doc.type.schema.nodeFromJSON(doc.toJSON()));
};

const outcome = <T>(run: () => T): { value: T } | { error: string } => {
  try {
    return { value: run() };
  } catch (error) {
    return { error: errorOf(error) };
  }
};

/** The digest as it is without anything kept: the whole canonical text, hashed. */
const wholeDigest = (version: Version, state: State) =>
  outcome(() => {
    const canonical = canonicalizeJcs(VERSIONS[version].replayer.toCanonical(unknownCopy(state)));
    return { canonical, sha256: sha256(canonical) };
  });
const keptDigest = (version: Version, state: State) =>
  outcome(() => {
    const { canonical, sha256: hash } = VERSIONS[version].replayer.digest!(state);
    return { canonical, sha256: hash };
  });

const tally = { applied: 0, refused: 0, irregular: 0 };

/** Plays `edits` both ways and compares them after every event. */
function compare(version: Version, start: JcsJsonValue, edits: readonly Edit[]): void {
  const { replayer } = VERSIONS[version];
  let state = replayer.load(start);
  expect(keptDigest(version, state)).toEqual(wholeDigest(version, state));
  for (const edit of edits) {
    const steps = stepsOf(version, state, edit);
    if (steps === null) continue;
    let event = eventOf(steps);
    const whole = outcome(() => replayer.apply(unknownCopy(state), event));
    if (version === "v5" && "value" in whole) {
      // v5 decides by the recorded hash which spelling of a paragraph it keeps.
      const recorded = wholeDigest(version, whole.value);
      if ("value" in recorded) event = eventOf(steps, recorded.value.sha256);
    }
    const expected = outcome(() => replayer.apply(unknownCopy(state), event));
    const kept = outcome(() => replayer.apply(state, event));
    if ("error" in expected) {
      expect(kept).toEqual(expected);
      tally.refused++;
      continue;
    }
    if ("error" in kept) throw new Error(`only the kept replay refuses: ${kept.error}`);
    expect(documentOf(kept.value).toJSON()).toEqual(documentOf(expected.value).toJSON());
    const digest = wholeDigest(version, expected.value);
    expect(keptDigest(version, kept.value)).toEqual(digest);
    if ("error" in digest) {
      tally.irregular++;
      // Half of the irregular documents stay, so that later events meet them.
      if (edit.b % 2 === 0) continue;
    }
    tally.applied++;
    state = kept.value;
  }
}

const edits = fc.array(
  fc.record({
    kind: fc.constantFrom(...EDIT_KINDS),
    a: fc.nat({ max: 5000 }),
    b: fc.nat({ max: 5000 }),
    text: fc.constantFrom("a", "Ž", "\u{1F600}", "riječ ", '"\\', ""),
  }) as fc.Arbitrary<Edit>,
  { minLength: 1, maxLength: 25 },
);

describe("replay with kept block texts equals replay of the whole document (IP-17 B)", () => {
  for (const version of Object.keys(VERSIONS) as Version[]) {
    test.prop([fc.constantFrom(...STARTS[version]), edits], { numRuns: 200 })(
      `${version}: same hash after every event, same refusal at the same place`,
      (start, list) => compare(version, start, list),
    );
  }

  it("met accepted, refused and irregular events", () => {
    expect(tally.applied).toBeGreaterThan(500);
    expect(tally.refused).toBeGreaterThan(100);
    expect(tally.irregular).toBeGreaterThan(50);
  });
});
