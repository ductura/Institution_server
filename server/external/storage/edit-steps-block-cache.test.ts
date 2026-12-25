// @vitest-environment node
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import type { Node as PmNode } from "@tiptap/pm/model";
import { describe, expect, it } from "vitest";

import { canonicalizeJcs, type JcsJsonValue } from "../../domain/index.ts";

import { settleBlocks } from "./edit-steps-block-cache.ts";
import {
  documentOf,
  errorOf,
  eventOf,
  STARTS,
  VERSIONS,
  type State,
  type Version,
} from "./edit-steps-random-edits.fixture.ts";

/**
 * IP-17 B: the hash of a document made from kept block texts. The recorded
 * works were replayed by the code before it, so their hashes and refusals do
 * not depend on anything here. Synthetic only.
 */

type RecordedWork = {
  version: Version;
  start: JcsJsonValue;
  startSha256: string;
  /** Each event with what the earlier code answered: a hash or a refusal. */
  events: { steps: unknown[]; sha256?: string; error?: string }[];
};

const { works } = JSON.parse(
  readFileSync(new URL("./edit-steps-recorded-works.json", import.meta.url), "utf8"),
) as { works: RecordedWork[] };

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

const refusalOf = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    return errorOf(error);
  }
  throw new Error("nothing was refused");
};

describe("works recorded before the kept block texts", () => {
  it("holds two works of every version, with accepted and refused events", () => {
    for (const version of Object.keys(VERSIONS)) {
      const events = works.filter((work) => work.version === version).map((work) => work.events);
      expect(events.map((list) => list.length)).toEqual([30, 30]);
      expect(events.flat().filter((event) => event.sha256).length).toBeGreaterThanOrEqual(40);
      expect(events.flat().filter((event) => event.error).length).toBeGreaterThanOrEqual(5);
    }
  });

  it.each(works.map((work, index) => [`${index} (${work.version})`, work] as const))(
    "work %s: same canonical text, hash and refusal after every event",
    (_name, { version, start, startSha256, events }) => {
      const { replayer } = VERSIONS[version];
      let state = replayer.load(start);
      expect(replayer.digest!(state).sha256).toBe(startSha256);
      for (const { steps, sha256: hash, error } of events) {
        const apply = () => {
          const next = replayer.apply(state, eventOf(steps, hash));
          return { next, ...replayer.digest!(next), canonical: replayer.digest!(next).canonical };
        };
        if (hash === undefined) {
          expect(refusalOf(apply)).toBe(error);
          continue;
        }
        const after = apply();
        expect(after.sha256).toBe(hash);
        expect(sha256(after.canonical)).toBe(hash);
        expect(after.canonical).toBe(canonicalizeJcs(replayer.toCanonical(after.next)));
        state = after.next;
      }
    },
  );
});

describe("what compares blocks with each other is read again for every document", () => {
  const boxed = (version: "v4" | "v5") =>
    STARTS[version].find((start) => JSON.stringify(start).includes('"box"'))!;
  const addParagraph = (nodeId: string) =>
    eventOf([
      {
        stepType: "replace",
        from: 0,
        to: 0,
        slice: { content: [{ type: "paragraph", attrs: { nodeId: null } }] },
      },
      { stepType: "attr", pos: 0, attr: "nodeId", value: nodeId },
    ]);
  /** Id of the paragraph inside the box, and of a top-level paragraph. */
  const NESTED = "88888888-8888-4888-8888-888888888888";
  const TOP = "11111111-1111-4111-8111-111111111111";

  it.each([
    ["v4", "a top-level block", TOP],
    ["v4", "a block inside a box", NESTED],
    ["v5", "a top-level block", TOP],
    ["v5", "a block inside a box", NESTED],
  ] as const)("%s: a new block that repeats the id of %s is refused", (version, _name, id) => {
    const { replayer } = VERSIONS[version];
    const state = replayer.load(boxed(version));
    replayer.digest!(state); // every block's text is kept from here on
    expect(JSON.stringify(replayer.toCanonical(state))).toContain(id);
    const refused = (from: State) =>
      refusalOf(() => replayer.digest!(replayer.apply(from, addParagraph(id))));
    expect(refused(state)).toContain("block_identity");
    expect(refused(state)).toBe(
      refusalOf(() => replayer.toCanonical(replayer.apply(state, addParagraph(id)))),
    );
    // Refused again on the second try: a refusal leaves nothing kept.
    expect(refused(state)).toBe(refused(state));
    // A new id in the same place is accepted.
    const other = replayer.apply(state, addParagraph("99999999-9999-4999-8999-00000000abcd"));
    expect(replayer.digest!(other).canonical).toBe(canonicalizeJcs(replayer.toCanonical(other)));
  });

  it.each(["v1", "v1OnV2", "v2", "v3"] as const)(
    "%s: a repeated block id is refused",
    (version) => {
      const { replayer } = VERSIONS[version];
      const state = replayer.load(STARTS[version][0]!);
      replayer.digest!(state);
      const { nodes } = replayer.toCanonical(state) as unknown as { nodes: { id: string }[] };
      const repeated = addParagraph(nodes.at(-1)!.id);
      expect(refusalOf(() => replayer.digest!(replayer.apply(state, repeated)))).toContain(
        "block_identity",
      );
    },
  );

  it.each(["v2", "v4"] as const)("%s: sources change without a change in any block", (version) => {
    const { replayer } = VERSIONS[version];
    const state = replayer.load(STARTS[version][0]!);
    const before = replayer.digest!(state);
    const without = { ...(state as object), sources: [] } as unknown as State;
    const after = replayer.digest!(without);
    expect(after.canonical).toBe(canonicalizeJcs(replayer.toCanonical(without)));
    expect(after.sha256).not.toBe(before.sha256);
  });
});

describe("settleBlocks", () => {
  const { replayer } = VERSIONS.v4;
  const load = (): PmNode => documentOf(replayer.load(STARTS.v4[0]!));

  it("reads a block it has settled only once", () => {
    const doc = load();
    const read: PmNode[] = [];
    const unmark = (block: PmNode) => {
      read.push(block);
      return block;
    };
    settleBlocks(doc, unmark);
    expect(read).toHaveLength(doc.childCount);
    const longer = doc.copy(doc.content.addToEnd(load().child(1)));
    settleBlocks(longer, unmark);
    expect(read).toHaveLength(doc.childCount + 1);
  });

  it("refuses a block its own check refuses, every time", () => {
    const doc = load();
    const { heading, formula } = doc.type.schema.nodes;
    // A block node inside a heading: only the block's own check sees it.
    const bad = heading!.create(doc.child(0).attrs, formula!.create());
    const broken = doc.copy(doc.content.replaceChild(0, bad));
    for (let round = 0; round < 2; round++) {
      expect(refusalOf(() => settleBlocks(broken))).toBe(refusalOf(() => broken.check()));
    }
  });

  it("refuses a document with no block like the whole check", () => {
    const doc = load();
    const empty = doc.copy(doc.content.cut(0, 0));
    expect(refusalOf(() => settleBlocks(empty))).toBe(refusalOf(() => empty.check()));
  });
});
