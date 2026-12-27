// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { EvidenceEventV5 } from "../../domain/index.ts";

import { createEditStepsV4Replayer, createEditStepsV5Replayer } from "./edit-steps-v4-replayer.ts";
import type { EditStepsV4Document } from "./edit-steps-v4-rules.ts";

/** The work of an event is counted from the document and the steps. Synthetic only. */

const REPLAYERS = { 4: createEditStepsV4Replayer(), 5: createEditStepsV5Replayer() };
type Version = keyof typeof REPLAYERS;

const id = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, "0")}`;
const load = (version: Version, texts: readonly string[], titles: readonly string[] = []) =>
  REPLAYERS[version].load({
    schemaVersion: version,
    nodes: texts.map((text, index) => ({
      type: "paragraph",
      id: id(index),
      children: text === "" ? [] : [{ type: "text", text, marks: [] }],
    })),
    sources: titles.map((title, index) => ({
      id: id(1_000 + index),
      type: "book",
      title,
      authors: [{ kind: "person", family: "Izmisljeni", given: "Autor" }],
      year: 2020,
      place: "Izmisljeno mjesto",
      publisher: "Izmisljena naklada",
    })),
  });
const event = (steps: unknown[]) =>
  ({
    steps,
    beforeDocumentHash: "0".repeat(64),
    afterDocumentHash: "0".repeat(64),
  }) as unknown as EvidenceEventV5;
const type = (text = "a", at = 1) => ({
  stepType: "replace",
  from: at,
  to: at,
  slice: { content: [{ type: "text", text }] },
});

function play(version: Version, state: EditStepsV4Document, steps: unknown[]) {
  const run = REPLAYERS[version].applyInParts(state, event(steps));
  let work = 0;
  let next = run.next();
  for (; !next.done; next = run.next()) work += next.value ?? 0;
  return { work, state: next.value };
}
const workOf = (version: Version, state: EditStepsV4Document, steps: unknown[]) =>
  play(version, state, steps).work;

describe.each([4, 5] as const)("the work of a v%i event", (version) => {
  it("is the same for the same input, whatever was kept from before", () => {
    const texts = ["prvi", "drugi", ""];
    const steps = [type(), type("bb", 3)];
    const first = load(version, texts);
    const work = workOf(version, first, steps);
    expect(work).toBeGreaterThan(0);
    expect(workOf(version, first, steps)).toBe(work);
    expect(workOf(version, load(version, texts), steps)).toBe(work);
  });

  it("grows with every step, block, inline node and character the replay reads", () => {
    const base = workOf(version, load(version, ["aaaa"]), [type()]);
    const more = {
      steps: workOf(version, load(version, ["aaaa"]), [type(), type()]),
      blocks: workOf(version, load(version, ["aaaa", "", "", ""]), [type()]),
      characters: workOf(version, load(version, ["a".repeat(4_000)]), [type()]),
      sources: workOf(version, load(version, ["aaaa"], ["Izmisljeni naslov"]), [type()]),
    };
    for (const work of Object.values(more)) expect(work).toBeGreaterThan(base);
  });

  it("does not count again what a later event leaves as it was", () => {
    const state = load(version, ["prvi", "b".repeat(50_000)]);
    const at = 7;
    const inLong = workOf(version, state, [type("a", at)]);
    expect(workOf(version, state, [type()])).toBeLessThan(inLong / 5);
  });
});

it("counts both readings of a v5 event that may be read twice", () => {
  const paragraph = (indent: number | null) => [
    {
      stepType: "replace",
      from: 0,
      to: 0,
      slice: {
        content: [
          {
            type: "paragraph",
            attrs: { align: null, indent, nodeId: null, variantGroup: null },
            content: [{ type: "text", text: "novi" }],
          },
        ],
      },
    },
    { stepType: "attr", pos: 0, attr: "nodeId", value: id(9) },
  ];
  const state = load(5, ["prvi", "drugi"]);
  expect(workOf(5, state, paragraph(0))).toBeGreaterThan(1.9 * workOf(5, state, paragraph(null)));
});
