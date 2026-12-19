// @vitest-environment node
import { createHash } from "node:crypto";

import { type Node as PmNode } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";
import { describe, expect, it } from "vitest";

import {
  canonicalizeJcs,
  EvidenceContentNotSupportedV2,
  REVISION_ZERO_V4_JCS,
  REVISION_ZERO_V5_JCS,
  REVISION_ZERO_V5_SHA256,
  validateDocumentV5,
  type EvidenceEventV3,
  type JcsJsonValue,
} from "../../domain/index.ts";

import { removedRangeSha256 } from "./edit-steps-v1-replayer.ts";
import { createEditStepsV4Replayer, createEditStepsV5Replayer } from "./edit-steps-v4-replayer.ts";
import {
  editStepJsonV4,
  editStepsV4Schema,
  editStepsV5Schema,
  type EditStepsV4Document,
} from "./edit-steps-v4-rules.ts";

/**
 * Replay of `ductus-edit-steps-v5` (ED-OGL-POPISI-SRV-2;
 * docs/contracts/document-schema-v5.md §9, §10 and §12 classes 69 to 75). The
 * steps are written by ProseMirror's own transforms on the v5 schema, as the
 * editor v5 writes them, and replayed from the v5 revision 0. Synthetic only:
 * invented ids and filler text.
 */

const P0 = "00000000-0000-4000-8000-000000000000";
const P1 = "aaaaaaaa-aaaa-4aaa-8aaa-000000000051";
const X1 = "aaaaaaaa-aaaa-4aaa-8aaa-000000000052";
const L1 = "aaaaaaaa-aaaa-4aaa-8aaa-000000000053";
const C1 = "aaaaaaaa-aaaa-4aaa-8aaa-000000000054";

const schema = editStepsV5Schema();
const replayer = createEditStepsV5Replayer();
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

const event = (steps: unknown): EvidenceEventV3 =>
  ({
    sequence: 1,
    source: "editor",
    steps,
    beforeDocumentHash: "0".repeat(64),
    afterDocumentHash: "0".repeat(64),
  }) as unknown as EvidenceEventV3;

/** The steps of `tr` as capture writes them: the step form and `removedSha256`. */
function record(tr: Transform): unknown[] {
  return tr.steps.map((step, i) => {
    const json = editStepJsonV4(step.toJSON()) as Record<string, unknown>;
    const [from, to] = [json.from as number, json.to as number];
    if (json.stepType === "replace" && to > from && json.structure !== true) {
      json.removedSha256 = removedRangeSha256(tr.docs[i]!, from, to);
    }
    return json;
  });
}

const zero = () => replayer.load(JSON.parse(REVISION_ZERO_V5_JCS) as JcsJsonValue);

/** Plays `build` on `state`, checks the replay agrees with ProseMirror, returns the steps. */
function play(
  state: EditStepsV4Document,
  build: (tr: Transform) => void,
): { steps: unknown[]; state: EditStepsV4Document } {
  const tr = new Transform(state.doc);
  build(tr);
  const steps = record(tr);
  const next = replayer.apply(state, event(steps));
  expect(next.doc.eq(tr.doc)).toBe(true);
  return { steps, state: next };
}

/** The position of the block with this id. */
function at(doc: PmNode, id: string): number {
  let found = -1;
  doc.descendants((node, pos) => {
    if (found < 0 && node.attrs.nodeId === id) found = pos;
    return found < 0;
  });
  if (found < 0) throw new Error(`no block ${id}`);
  return found;
}

const markup = (tr: Transform, id: string, attrs: Record<string, unknown>) => {
  const pos = at(tr.doc, id);
  tr.setNodeMarkup(pos, null, { ...tr.doc.nodeAt(pos)!.attrs, ...attrs });
};

/** A paragraph after the first, named P1, holding `text`. */
const withSecond = (text: string) =>
  play(zero(), (tr) => {
    tr.insert(1, schema.text("Prvi odlomak."));
    const end = tr.doc.content.size;
    tr.insert(end, schema.nodes.paragraph!.create({ nodeId: null }, schema.text(text)));
    tr.setNodeAttribute(end, "nodeId", P1);
  }).state;

const canonicalOf = (state: EditStepsV4Document) =>
  replayer.toCanonical(state) as unknown as { schemaVersion: number; nodes: unknown[] };

describe("ductus-edit-steps-v5 replay (ED-OGL-POPISI-SRV-2)", () => {
  it("starts at the v5 revision 0 and gives it back byte for byte", () => {
    expect(replayer.transactionFormat).toBe("ductus-edit-steps-v5");
    expect(canonicalizeJcs(replayer.toCanonical(zero()))).toBe(REVISION_ZERO_V5_JCS);
    expect(sha256(REVISION_ZERO_V5_JCS)).toBe(REVISION_ZERO_V5_SHA256);
  });

  it("class 69 and 70: alignment and indent change by replaceAround and stay in the document", () => {
    let state = withSecond("Drugi odlomak.");
    const changed = play(state, (tr) => markup(tr, P1, { align: "justify", indent: 2 }));
    expect(changed.steps).toHaveLength(1);
    expect(changed.steps[0]).toMatchObject({ stepType: "replaceAround", structure: true });
    state = changed.state;
    const second = canonicalOf(state).nodes[1];
    expect(second).toEqual({
      type: "paragraph",
      id: P1,
      align: "justify",
      indent: 2,
      children: [{ type: "text", text: "Drugi odlomak.", marks: [] }],
    });
    expect(validateDocumentV5(replayer.toCanonical(state)).ok).toBe(true);
    // Every alignment and indent the contract names replays.
    for (const align of ["left", "center", "right", "justify"]) {
      for (const indent of [0, 5]) {
        const next = play(state, (tr) => markup(tr, P1, { align, indent: indent })).state;
        expect(canonicalOf(next).nodes[1]).toMatchObject({ align, indent });
        state = next.doc.eq(state.doc) ? state : next;
      }
    }
  });

  it("class 76: an explicit left and 0 are kept, and differ from the absent fields", () => {
    const plain = withSecond("Odlomak.");
    const explicit = play(plain, (tr) => markup(tr, P1, { align: "left", indent: 0 })).state;
    expect(canonicalOf(explicit).nodes[1]).toMatchObject({ align: "left", indent: 0 });
    expect(canonicalizeJcs(replayer.toCanonical(explicit))).not.toBe(
      canonicalizeJcs(replayer.toCanonical(plain)),
    );
    // Back to absent, written as null in the step and left out of the document.
    const back = play(explicit, (tr) => markup(tr, P1, { align: null, indent: null })).state;
    expect(replayer.toCanonical(back)).toEqual(replayer.toCanonical(plain));
  });

  it("class 72: strike comes and goes by addMark and removeMark, after underline", () => {
    const start = play(zero(), (tr) => tr.insert(1, schema.text("kompost i lišće"))).state;
    const marked = play(start, (tr) => {
      tr.addMark(1, 8, schema.marks.strike!.create());
      tr.addMark(1, 8, schema.marks.underline!.create());
      tr.addMark(1, 8, schema.marks.highlight!.create({ color: "#f2d24b" }));
    }).state;
    expect(canonicalOf(marked).nodes[0]).toMatchObject({
      children: [
        {
          text: "kompost",
          marks: ["underline", "strike", { color: "#f2d24b", type: "highlight" }],
        },
        { text: " i lišće", marks: [] },
      ],
    });
    const plain = play(marked, (tr) => {
      tr.removeMark(1, 8, schema.marks.strike!);
      tr.removeMark(1, 8, schema.marks.underline!);
      tr.removeMark(1, 8, schema.marks.highlight!);
    }).state;
    expect(replayer.toCanonical(plain)).toEqual(replayer.toCanonical(start));
  });

  it("class 71: list levels 0 to 8 replay; 9 is refused before anything is applied", () => {
    let state = play(zero(), (tr) => {
      const end = tr.doc.content.size;
      tr.insert(end, schema.nodes.bulletItem!.create({ nodeId: null }, schema.text("Natuknica")));
      tr.setNodeAttribute(end, "nodeId", L1);
    }).state;
    for (const level of [3, 8]) {
      state = play(state, (tr) => markup(tr, L1, { level })).state;
      expect(canonicalOf(state).nodes[1]).toMatchObject({ type: "bulletItem", level });
    }
    const nine = record(
      (() => {
        const tr = new Transform(state.doc);
        markup(tr, L1, { level: 9 });
        return tr;
      })(),
    );
    expect(() => replayer.apply(state, event(nine))).toThrow(/invalid_value/);
  });

  it("aligns a paragraph inside a box", () => {
    let state = withSecond("U okviru.");
    state = play(state, (tr) => {
      const start = at(tr.doc, P1);
      const range = tr.doc.resolve(start + 1).blockRange()!;
      tr.wrap(range, [{ type: schema.nodes.box!, attrs: { nodeId: null, kind: "theorem" } }]);
      tr.setNodeAttribute(start, "nodeId", X1);
    }).state;
    state = play(state, (tr) => markup(tr, P1, { align: "center", indent: 1 })).state;
    expect(canonicalOf(state).nodes[1]).toMatchObject({
      type: "box",
      id: X1,
      children: [{ id: P1, align: "center", indent: 1 }],
    });
  });

  it("replays a browser split with explicit null alignment, indent and variant group", () => {
    const content = (attrs: Record<string, unknown>) => [
      { type: "paragraph", attrs: { nodeId: P0, ...attrs } },
      { type: "paragraph", attrs: { nodeId: null, ...attrs } },
    ];
    const split = (attrs: Record<string, unknown>) => ({
      stepType: "replace",
      from: 1,
      to: 1,
      structure: true,
      slice: { openStart: 1, openEnd: 1, content: content(attrs) },
    });
    const assignId = { stepType: "attr", pos: 2, attr: "nodeId", value: P1 };
    const withNulls = replayer.apply(
      zero(),
      event([split({ align: null, indent: null, variantGroup: null }), assignId]),
    );
    const omitted = replayer.apply(zero(), event([split({}), assignId]));
    expect(replayer.toCanonical(withNulls)).toEqual(replayer.toCanonical(omitted));
    expect(canonicalOf(omitted).nodes).toEqual([
      { type: "paragraph", id: P0, children: [] },
      { type: "paragraph", id: P1, children: [] },
    ]);
  });
});

describe("ductus-edit-steps-v5 refusals (ED-OGL-POPISI-SRV-2)", () => {
  it("strike in a code block and in a footnote's content is refused", () => {
    const code = play(zero(), (tr) => {
      const end = tr.doc.content.size;
      tr.insert(end, schema.nodes.codeBlock!.create({ nodeId: null }, schema.text("x = 1")));
      tr.setNodeAttribute(end, "nodeId", C1);
    }).state;
    const inside = at(code.doc, C1) + 1;
    expect(() =>
      replayer.apply(
        code,
        event([{ stepType: "addMark", from: inside, to: inside + 1, mark: { type: "strike" } }]),
      ),
    ).toThrow(/step_changes_nothing/);
    const footnote = {
      stepType: "replace",
      from: 1,
      to: 1,
      slice: {
        content: [
          {
            type: "footnote",
            text: "bilješka",
            content: [{ type: "text", text: "bilješka", marks: ["strike"] }],
          },
        ],
      },
    };
    expect(() => replayer.apply(zero(), event([footnote]))).toThrow(/invalid_/);
  });

  it("an alignment on another block, or an unknown alignment, is refused", () => {
    const state = play(zero(), (tr) => {
      const end = tr.doc.content.size;
      tr.insert(end, schema.nodes.bulletItem!.create({ nodeId: null }, schema.text("Stavka")));
      tr.setNodeAttribute(end, "nodeId", L1);
    }).state;
    const pos = at(state.doc, L1);
    const around = (type: string, attrs: Record<string, unknown>) => ({
      stepType: "replaceAround",
      from: pos,
      to: pos + state.doc.nodeAt(pos)!.nodeSize,
      gapFrom: pos + 1,
      gapTo: pos + state.doc.nodeAt(pos)!.nodeSize - 1,
      insert: 1,
      slice: { content: [{ type, attrs: { nodeId: L1, ...attrs } }] },
      structure: true,
    });
    expect(() => replayer.apply(state, event([around("bulletItem", { align: "center" })]))).toThrow(
      /unknown_field/,
    );
    expect(() => replayer.apply(state, event([around("paragraph", { align: "centre" })]))).toThrow(
      /invalid_value/,
    );
    expect(() => replayer.apply(state, event([around("paragraph", { indent: 6 })]))).toThrow(
      /invalid_value/,
    );
  });

  it("v5 and v4 each read only their own documents, states and marks", () => {
    const v4 = createEditStepsV4Replayer();
    expect(() => replayer.load(JSON.parse(REVISION_ZERO_V4_JCS) as JcsJsonValue)).toThrow(
      /invalid_document/,
    );
    expect(() => v4.load(JSON.parse(REVISION_ZERO_V5_JCS) as JcsJsonValue)).toThrow(
      /invalid_document/,
    );
    // A state of one version is never applied or written by the other.
    const v4State = v4.load(JSON.parse(REVISION_ZERO_V4_JCS) as JcsJsonValue);
    const insert = [
      { stepType: "replace", from: 1, to: 1, slice: { content: [{ type: "text", text: "x" }] } },
    ];
    expect(() => replayer.apply(v4State, event(insert))).toThrow(/invalid_document/);
    expect(() => replayer.toCanonical(v4State)).toThrow(/invalid_document/);
    expect(() => v4.apply(zero(), event(insert))).toThrow(/invalid_document/);
    expect(editStepsV4Schema().marks.strike).toBeUndefined();
    expect(editStepsV4Schema().nodes.paragraph!.spec.attrs).not.toHaveProperty("align");
    // `strike` is no mark of v4: the content is of a later format (F-150).
    const strike = [
      { stepType: "replace", from: 1, to: 1, slice: { content: [{ type: "text", text: "x" }] } },
      { stepType: "addMark", from: 1, to: 2, mark: { type: "strike" } },
    ];
    expect(() => v4.apply(v4State, event(strike))).toThrow(EvidenceContentNotSupportedV2);
    // v4 steps that set an alignment are refused by the v4 reader.
    const align = [
      {
        stepType: "replaceAround",
        from: 0,
        to: 2,
        gapFrom: 1,
        gapTo: 1,
        insert: 1,
        slice: { content: [{ type: "paragraph", attrs: { nodeId: P0, align: "center" } }] },
        structure: true,
      },
    ];
    expect(() => v4.apply(v4State, event(align))).toThrow(/unknown_field/);
    expect(() => replayer.apply(zero(), event(align))).not.toThrow();
  });
});
