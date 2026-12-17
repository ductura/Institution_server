// @vitest-environment node
import { createHash } from "node:crypto";

import { Fragment, Slice, type Node as PmNode } from "@tiptap/pm/model";
import { ReplaceStep, Transform } from "@tiptap/pm/transform";
import { describe, expect, it } from "vitest";

import {
  canonicalizeJcs,
  REVISION_ZERO_V3_JCS,
  REVISION_ZERO_V4_JCS,
  validateVersionedDocument,
  type EvidenceEventV3,
  type JcsJsonValue,
} from "../../domain/index.ts";

import { createEditStepsV3Replayer } from "./edit-steps-v2-replayer.ts";
import { removedRangeSha256 } from "./edit-steps-v1-replayer.ts";
import { createEditStepsV4Replayer } from "./edit-steps-v4-replayer.ts";
import {
  editStepJsonV4,
  editStepsV4Schema,
  type EditStepsV4Document,
} from "./edit-steps-v4-rules.ts";

/**
 * Replay of `ductus-edit-steps-v4` (KR-V4-SRV; docs/contracts/document-schema-v4.md
 * §9, §10 and §12 classes 61 to 64). The steps are written by ProseMirror's
 * own transforms on the v4 schema, as the editor v4 writes them, and replayed
 * from the v4 revision 0. Synthetic only: invented ids and filler text.
 */

const P0 = "00000000-0000-4000-8000-000000000000";
const P1 = "aaaaaaaa-aaaa-4aaa-8aaa-000000000001";
const P2 = "aaaaaaaa-aaaa-4aaa-8aaa-000000000002";
const T1 = "aaaaaaaa-aaaa-4aaa-8aaa-000000000003";
const X1 = "aaaaaaaa-aaaa-4aaa-8aaa-000000000004";
const F1 = "aaaaaaaa-aaaa-4aaa-8aaa-000000000005";
const O1 = "aaaaaaaa-aaaa-4aaa-8aaa-000000000006";
const I1 = "aaaaaaaa-aaaa-4aaa-8aaa-000000000007";
const PASTE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const S1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const schema = editStepsV4Schema();
const replayer = createEditStepsV4Replayer();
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

const zero = () => replayer.load(JSON.parse(REVISION_ZERO_V4_JCS) as JcsJsonValue);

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

/** The position just inside the block with this id (its content starts there). */
function inside(doc: PmNode, id: string): number {
  let found = -1;
  doc.descendants((node, pos) => {
    if (found < 0 && node.attrs.nodeId === id) found = node.isLeaf ? pos : pos + 1;
    return found < 0;
  });
  if (found < 0) throw new Error(`no block ${id}`);
  return found;
}
const before = (doc: PmNode, id: string) => {
  const pos = inside(doc, id);
  return doc.nodeAt(pos)?.attrs.nodeId === id ? pos : pos - 1;
};

/** A document v4 with every block, atom and mark kind the replay is asked to carry. */
function buildRich(): EditStepsV4Document {
  let state = zero();
  // Text into revision 0's paragraph, then a split and the new block's id.
  state = play(state, (tr) => tr.insert(1, schema.text("Prvi odlomak."))).state;
  state = play(state, (tr) => {
    const end = inside(tr.doc, P0) + tr.doc.nodeAt(0)!.content.size;
    tr.split(end, 1, [{ type: schema.nodes.paragraph!, attrs: { nodeId: null } }]);
    tr.setNodeAttribute(end + 1, "nodeId", P1);
    tr.insert(end + 2, schema.text("Drugi odlomak o kompostu."));
  }).state;
  // A table at the end, then its id, then a cell changed as one replace (§9 t. 3).
  state = play(state, (tr) => {
    const end = tr.doc.content.size;
    tr.insert(
      end,
      schema.nodes.table!.create({
        nodeId: null,
        rows: [
          ["Grad", "Udio"],
          ["Izmišljeni Grad", "12 %"],
        ],
        header: true,
        stripes: false,
        landscape: false,
      }),
    );
    tr.setNodeAttribute(end, "nodeId", T1);
  }).state;
  state = play(state, (tr) => {
    const pos = before(tr.doc, T1);
    const table = tr.doc.nodeAt(pos)!;
    tr.setNodeMarkup(pos, null, {
      ...table.attrs,
      rows: [
        ["Grad", "Udio"],
        ["Izmišljeni Grad", "13 %"],
      ],
      title: "Kompostiranje po gradovima",
    });
  }).state;
  // P1 wrapped in a new box, the box's id, then a split inside the box.
  state = play(state, (tr) => {
    const start = before(tr.doc, P1);
    const range = tr.doc.resolve(start + 1).blockRange()!;
    tr.wrap(range, [{ type: schema.nodes.box!, attrs: { nodeId: null, kind: "theorem" } }]);
    tr.setNodeAttribute(start, "nodeId", X1);
  }).state;
  state = play(state, (tr) => {
    const at = inside(tr.doc, P1) + "Drugi odlomak".length;
    tr.split(at, 1, [{ type: schema.nodes.paragraph!, attrs: { nodeId: null } }]);
    tr.setNodeAttribute(at + 1, "nodeId", P2);
  }).state;
  // Marks with and without attributes; `sub` replaces `sup` (excludes).
  state = play(state, (tr) => {
    const from = inside(tr.doc, P1);
    tr.addMark(from, from + 5, schema.marks.highlight!.create({ color: "#f2d24b" }));
    tr.addMark(from + 1, from + 3, schema.marks.sup!.create());
    tr.addMark(from + 1, from + 3, schema.marks.sub!.create());
    tr.addMark(from + 5, from + 9, schema.marks.lang!.create({ lang: "en" }));
  }).state;
  // Pasted text with its provenance, an inline formula, a formula block.
  state = play(state, (tr) => {
    const at = inside(tr.doc, P2) + 1;
    tr.insert(at, schema.text("zalijepljeno", [schema.marks.paste!.create({ pasteId: PASTE })]));
    tr.insert(at, schema.nodes.inlineFormula!.create({ tex: "x^{2}" }));
    const end = tr.doc.content.size;
    tr.insert(end, schema.nodes.formula!.create({ nodeId: null, tex: "a = b" }));
    tr.setNodeAttribute(end, "nodeId", F1);
  }).state;
  // A numbered item and an image, each new and then named.
  state = play(state, (tr) => {
    let end = tr.doc.content.size;
    tr.insert(end, schema.nodes.orderedItem!.create({ nodeId: null }, schema.text("Stavka")));
    tr.setNodeAttribute(end, "nodeId", O1);
    end = tr.doc.content.size;
    tr.insert(
      end,
      schema.nodes.image!.create({
        nodeId: null,
        widthPercent: 60,
        align: "center",
        landscape: false,
      }),
    );
    tr.setNodeAttribute(end, "nodeId", I1);
  }).state;
  // Revision 0's paragraph becomes a code block (markup), then the box is lifted.
  state = play(state, (tr) => {
    tr.setNodeMarkup(0, schema.nodes.codeBlock, { nodeId: P0, language: "python" });
  }).state;
  return state;
}

describe("ductus-edit-steps-v4 replay (KR-V4-SRV)", () => {
  it("adds, reloads and removes underline without changing adjacent text", () => {
    const start = play(zero(), (tr) => tr.insert(1, schema.text("čaj i kruh"))).state;
    const mark = schema.marks.underline!.create();
    const marked = play(start, (tr) => tr.addMark(1, 4, mark)).state;
    const saved = replayer.toCanonical(marked);
    expect(saved).toMatchObject({
      nodes: [
        {
          children: [
            { text: "čaj", marks: ["underline"] },
            { text: " i kruh", marks: [] },
          ],
        },
      ],
    });
    const restored = replayer.load(saved);
    const plain = play(restored, (tr) => tr.removeMark(1, 4, mark)).state;
    expect(replayer.toCanonical(plain)).toEqual(replayer.toCanonical(start));
  });

  it("replays a browser paragraph split with explicit null variant groups", () => {
    const split = {
      stepType: "replace",
      from: 1,
      to: 1,
      structure: true,
      slice: {
        openStart: 1,
        openEnd: 1,
        content: [
          { type: "paragraph", attrs: { nodeId: P0, variantGroup: null } },
          { type: "paragraph", attrs: { nodeId: null, variantGroup: null } },
        ],
      },
    };
    const assignId = { stepType: "attr", pos: 2, attr: "nodeId", value: P1 };
    const steps = [split, assignId];
    const original = canonicalizeJcs(steps);
    const splitState = replayer.apply(zero(), event(steps));
    expect(canonicalizeJcs(steps)).toBe(original);
    const omitted = {
      ...split,
      slice: {
        ...split.slice,
        content: [
          { type: "paragraph", attrs: { nodeId: P0 } },
          { type: "paragraph", attrs: { nodeId: null } },
        ],
      },
    };
    expect(replayer.toCanonical(splitState)).toEqual(
      replayer.toCanonical(replayer.apply(zero(), event([omitted, assignId]))),
    );

    const next = replayer.apply(
      splitState,
      event([
        {
          stepType: "replace",
          from: 3,
          to: 3,
          slice: { content: [{ type: "text", text: "Drugi odlomak" }] },
        },
      ]),
    );
    const canonical = replayer.toCanonical(next);
    expect(canonical).toEqual({
      schemaVersion: 4,
      sources: [],
      nodes: [
        { type: "paragraph", id: P0, children: [] },
        {
          type: "paragraph",
          id: P1,
          children: [{ type: "text", text: "Drugi odlomak", marks: [] }],
        },
      ],
    });
    expect(sha256(canonicalizeJcs(canonical))).toBe(
      "36b0dd75d0995a7a677ea6f6684f3cdd9a6683ca5c3065510b1d188c71f1b066",
    );
  });

  it("replays list levels (§2.3): a new item, a level change and a split keep the level", () => {
    const L1 = "aaaaaaaa-aaaa-4aaa-8aaa-000000000011";
    const L2 = "aaaaaaaa-aaaa-4aaa-8aaa-000000000012";
    let state = play(zero(), (tr) => {
      const end = tr.doc.content.size;
      tr.insert(end, schema.nodes.bulletItem!.create({ nodeId: null }, schema.text("Natuknica")));
      tr.setNodeAttribute(end, "nodeId", L1);
    }).state;
    // Tab: the item goes one level deeper (setNodeMarkup, a replaceAround).
    const tab = play(state, (tr) => {
      const pos = before(tr.doc, L1);
      tr.setNodeMarkup(pos, null, { ...tr.doc.nodeAt(pos)!.attrs, level: 2 });
    });
    expect(tab.steps[0]).toMatchObject({ stepType: "replaceAround", structure: true });
    state = tab.state;
    // Enter at the end: the new item takes the level of the one it was split from.
    state = play(state, (tr) => {
      const at = inside(tr.doc, L1) + "Natuknica".length;
      tr.split(at, 1, [{ type: schema.nodes.bulletItem!, attrs: { nodeId: null, level: 2 } }]);
      tr.setNodeAttribute(at + 1, "nodeId", L2);
    }).state;
    // Shift+Tab on the second item back to level 0, written as absent.
    state = play(state, (tr) => {
      const pos = before(tr.doc, L2);
      tr.setNodeMarkup(pos, schema.nodes.orderedItem, { nodeId: L2, level: null });
    }).state;
    const canonical = replayer.toCanonical(state) as unknown as { nodes: unknown[] };
    expect(validateVersionedDocument(canonical).ok).toBe(true);
    expect(canonical.nodes.slice(1)).toEqual([
      {
        type: "bulletItem",
        id: L1,
        level: 2,
        children: [{ type: "text", text: "Natuknica", marks: [] }],
      },
      { type: "orderedItem", id: L2, children: [] },
    ]);
    // A level out of range in a step is refused before anything is applied.
    expect(() =>
      replayer.apply(
        state,
        event([
          {
            stepType: "replace",
            from: 1,
            to: 1,
            structure: true,
            slice: {
              openStart: 1,
              openEnd: 1,
              content: [
                { type: "paragraph", attrs: { nodeId: P0 } },
                { type: "bulletItem", attrs: { nodeId: null, level: 3 } },
              ],
            },
          },
        ]),
      ),
    ).toThrow();
  });

  it("replays every v4 block, atom and mark from the v4 revision 0 to a valid document", () => {
    const state = buildRich();
    const canonical = replayer.toCanonical(state);
    const valid = validateVersionedDocument(canonical);
    expect(valid.ok && valid.doc.schemaVersion).toBe(4);
    const doc = canonical as unknown as { nodes: Record<string, unknown>[] };
    expect(doc.nodes.map((node) => node.type)).toEqual([
      "codeBlock",
      "box",
      "table",
      "formula",
      "orderedItem",
      "image",
    ]);
    expect(doc.nodes[0]).toEqual({
      children: [{ marks: [], text: "Prvi odlomak.", type: "text" }],
      id: P0,
      language: "python",
      type: "codeBlock",
    });
    expect(doc.nodes[2]).toMatchObject({
      id: T1,
      rows: [
        ["Grad", "Udio"],
        ["Izmišljeni Grad", "13 %"],
      ],
      title: "Kompostiranje po gradovima",
    });
    const box = doc.nodes[1] as { kind: string; children: { id: string; children: unknown[] }[] };
    expect(box.kind).toBe("theorem");
    expect(box.children.map((child) => child.id)).toEqual([P1, P2]);
    expect(box.children[0]!.children[0]).toEqual({
      marks: [{ color: "#f2d24b", type: "highlight" }],
      text: "D",
      type: "text",
    });
    expect(box.children[0]!.children[1]).toEqual({
      marks: ["sub", { color: "#f2d24b", type: "highlight" }],
      text: "ru",
      type: "text",
    });
    expect(box.children[1]!.children.slice(0, 3)).toEqual([
      { marks: [], text: " ", type: "text" },
      { tex: "x^{2}", type: "inlineFormula" },
      { marks: [{ pasteId: PASTE, type: "paste" }], text: "zalijepljeno", type: "text" },
    ]);
    // The canonical document loads back to the same document.
    const again = replayer.toCanonical(replayer.load(canonical));
    expect(canonicalizeJcs(again)).toBe(canonicalizeJcs(canonical));
  });

  it("lifts a whole box and keeps its paragraphs (§9 t. 5)", () => {
    const state = buildRich();
    const lifted = play(state, (tr) => {
      const start = before(tr.doc, X1);
      const box = tr.doc.nodeAt(start)!;
      const range = tr.doc.resolve(start + 2).blockRange(tr.doc.resolve(start + box.nodeSize - 2))!;
      tr.lift(range, 0);
    });
    expect(lifted.steps).toEqual([
      expect.objectContaining({ stepType: "replaceAround", insert: 0, structure: true }),
    ]);
    const doc = replayer.toCanonical(lifted.state) as unknown as { nodes: { type: string }[] };
    expect(doc.nodes.map((node) => node.type).slice(0, 3)).toEqual([
      "codeBlock",
      "paragraph",
      "paragraph",
    ]);
  });

  it("removes text and an atom only with the hash of what is removed (B-12)", () => {
    const state = buildRich();
    const { steps } = play(state, (tr) => {
      const at = inside(tr.doc, P2);
      tr.delete(at, at + 3);
    });
    const step = steps[0] as Record<string, unknown>;
    expect(step.removedSha256).toMatch(/^[0-9a-f]{64}$/);
    const wrong = { ...step, removedSha256: "f".repeat(64) };
    expect(() => replayer.apply(state, event([wrong]))).toThrow(/removed_range_hash/);
  });

  it("sets, replaces and removes the cover with the old cover's hash (§9 t. 7)", () => {
    let state = zero();
    const first = { place: "Zagreb", study: "Izmišljeni studij" };
    state = replayer.apply(state, event([{ cover: first, stepType: "coverSet" }]));
    expect(() => replayer.apply(state, event([{ cover: first, stepType: "coverSet" }]))).toThrow(
      /removed_range_record/,
    );
    const old = sha256(canonicalizeJcs(first));
    expect(() =>
      replayer.apply(state, event([{ cover: first, removedSha256: old, stepType: "coverSet" }])),
    ).toThrow(/not_canonical/);
    const second = { date: "studeni 2026.", place: "Split" };
    state = replayer.apply(
      state,
      event([{ cover: second, removedSha256: old, stepType: "coverSet" }]),
    );
    expect((replayer.toCanonical(state) as { cover?: unknown }).cover).toEqual(second);
    state = replayer.apply(
      state,
      event([{ removedSha256: sha256(canonicalizeJcs(second)), stepType: "coverSet" }]),
    );
    expect(replayer.toCanonical(state)).not.toHaveProperty("cover");
    expect(() => replayer.apply(state, event([{ stepType: "coverSet" }]))).toThrow(/not_canonical/);
  });

  it("adds a source as in v2", () => {
    const source = {
      id: S1,
      authors: [{ kind: "person", family: "Prezime", given: "Ime" }],
      year: 2020,
      title: "Izvor 1",
      type: "book",
      place: "Zagreb",
      publisher: "Nakladnik",
    };
    const state = replayer.apply(zero(), event([{ source, stepType: "sourceSet" }]));
    expect((replayer.toCanonical(state) as { sources: unknown[] }).sources).toHaveLength(1);
  });
});

describe("ductus-edit-steps-v4 refusals (§12 classes 61 to 64)", () => {
  it("class 61: a changed block atom keeps its id and type, and carries the hash", () => {
    const state = buildRich();
    const { steps } = play(state, (tr) => {
      const pos = before(tr.doc, T1);
      tr.setNodeMarkup(pos, null, { ...tr.doc.nodeAt(pos)!.attrs, stripes: true });
    });
    const step = steps[0] as { slice: { content: { attrs: Record<string, unknown> }[] } };
    const other = structuredClone(step);
    other.slice.content[0]!.attrs.nodeId = F1;
    expect(() => replayer.apply(state, event([other]))).toThrow(/not_canonical/);
    const kind = structuredClone(step) as unknown as {
      slice: { content: Record<string, unknown>[] };
    };
    kind.slice.content[0] = { attrs: { nodeId: T1, tex: "a" }, type: "formula" };
    expect(() => replayer.apply(state, event([kind]))).toThrow(/not_canonical/);
    const bare = Object.fromEntries(
      Object.entries(step).filter(([key]) => key !== "removedSha256"),
    );
    expect(() => replayer.apply(state, event([bare]))).toThrow(/missing_field/);
  });

  it("class 62: provenance marks never come or go by a mark step", () => {
    const state = buildRich();
    const at = inside(state.doc, P2);
    for (const stepType of ["addMark", "removeMark"]) {
      for (const mark of [{ type: "imported" }, { attrs: { pasteId: PASTE }, type: "paste" }]) {
        expect(() =>
          replayer.apply(state, event([{ from: at, mark, stepType, to: at + 2 }])),
        ).toThrow(/invalid_mark/);
      }
    }
  });

  it("class 63: a wrapper keeps the id of the block it changes", () => {
    const state = buildRich();
    const { steps } = play(state, (tr) => {
      tr.setNodeMarkup(before(tr.doc, X1), null, { nodeId: X1, kind: "lemma" });
    });
    const forged = structuredClone(steps[0]) as {
      slice: { content: { attrs: Record<string, unknown> }[] };
    };
    forged.slice.content[0]!.attrs.nodeId = O1;
    expect(() => replayer.apply(state, event([forged]))).toThrow(/replace_around_identity/);
  });

  it("refuses an id given to a block that already has one, and a forged open side", () => {
    const state = buildRich();
    expect(() =>
      replayer.apply(
        state,
        event([{ attr: "nodeId", pos: before(state.doc, T1), stepType: "attr", value: F1 }]),
      ),
    ).toThrow(/attr_identity/);
    const { steps } = play(state, (tr) => {
      const at = inside(tr.doc, P1) + 2;
      tr.split(at, 1, [{ type: schema.nodes.paragraph!, attrs: { nodeId: null } }]);
    });
    const forged = structuredClone(steps[0]) as {
      slice: { content: { attrs: Record<string, unknown> }[] };
    };
    forged.slice.content[0]!.attrs.nodeId = P2;
    expect(() => replayer.apply(state, event([forged]))).toThrow(/open_start_block/);
  });

  it("class 64: v4 steps over a v3 work and v3 steps over a v4 work are refused", () => {
    expect(() => replayer.load(JSON.parse(REVISION_ZERO_V3_JCS) as JcsJsonValue)).toThrow(
      /invalid_document/,
    );
    const v3 = createEditStepsV3Replayer();
    expect(() => v3.load(JSON.parse(REVISION_ZERO_V4_JCS) as JcsJsonValue)).toThrow(
      /invalid_document/,
    );
    const steps = record(
      (() => {
        const tr = new Transform(zero().doc);
        tr.insert(1, schema.text("x"));
        tr.addMark(1, 2, schema.marks.highlight!.create({ color: "#7fc97f" }));
        return tr;
      })(),
    );
    const v3State = v3.load(JSON.parse(REVISION_ZERO_V3_JCS) as JcsJsonValue);
    // `highlight` is no mark of v3: the content is of a later format.
    expect(() => v3.apply(v3State, event(steps))).toThrow(
      /evidence content not supported: unknown_field/,
    );
    expect(replayer.transactionFormat).toBe("ductus-edit-steps-v4");
  });
});

describe("ductus-edit-steps-v4 refusals of structure and identity (review of #1107)", () => {
  const around = (over: object) => ({ stepType: "replaceAround", structure: true, ...over });
  const boxAt = (doc: PmNode) => before(doc, X1);

  it("wraps only whole paragraphs at the top level (replace_around_range)", () => {
    const state = buildRich();
    const start = inside(state.doc, P1) - 1;
    const end = start + state.doc.nodeAt(start)!.nodeSize;
    const wrap = around({
      from: start,
      to: end,
      gapFrom: start,
      gapTo: end,
      insert: 1,
      slice: { content: [{ type: "box", attrs: { nodeId: null, kind: "lemma" } }] },
    });
    expect(state.doc.resolve(start).depth).toBe(1);
    expect(() => replayer.apply(state, event([wrap]))).toThrow(/replace_around_range/);
  });

  it("lifts only a whole box (replace_around_range)", () => {
    const state = buildRich();
    const code = state.doc.nodeAt(0)!;
    expect(code.type.name).toBe("codeBlock");
    const lift = around({
      from: 0,
      to: code.nodeSize,
      gapFrom: 1,
      gapTo: code.nodeSize - 1,
      insert: 0,
    });
    expect(() => replayer.apply(state, event([lift]))).toThrow(/replace_around_range/);
  });

  it("changes exactly one whole block (replace_around_range)", () => {
    const state = buildRich();
    const pos = boxAt(state.doc);
    const size = state.doc.nodeAt(pos)!.nodeSize;
    const wider = around({
      from: pos,
      to: pos + size + 1,
      gapFrom: pos + 1,
      gapTo: pos + size,
      insert: 1,
      slice: { content: [{ type: "box", attrs: { nodeId: X1, kind: "lemma" } }] },
    });
    expect(() => replayer.apply(state, event([wider]))).toThrow(/replace_around_range/);
  });

  it("refuses a change of a block that changes nothing (replace_around_unchanged)", () => {
    const state = buildRich();
    const pos = boxAt(state.doc);
    const size = state.doc.nodeAt(pos)!.nodeSize;
    const same = around({
      from: pos,
      to: pos + size,
      gapFrom: pos + 1,
      gapTo: pos + size - 1,
      insert: 1,
      slice: { content: [{ type: "box", attrs: { nodeId: X1, kind: "theorem" } }] },
    });
    expect(() => replayer.apply(state, event([same]))).toThrow(/replace_around_unchanged/);
    // The same step with another kind is accepted: the refusal is the one above.
    const other = {
      ...same,
      slice: { content: [{ type: "box", attrs: { nodeId: X1, kind: "lemma" } }] },
    };
    expect(() => replayer.apply(state, event([other]))).not.toThrow();
  });

  it("refuses an end of a slice that does not repeat the block it continues (open_end_block)", () => {
    const state = buildRich();
    const a = inside(state.doc, P1) + 1;
    const b = inside(state.doc, P2) + 1;
    const p = schema.nodes.paragraph!;
    const slice = new Slice(
      Fragment.from([
        p.create({ nodeId: P1 }, schema.text("x")),
        p.create({ nodeId: P2 }, schema.text("y")),
      ]),
      1,
      1,
    );
    const tr = new Transform(state.doc);
    tr.step(new ReplaceStep(a, b, slice));
    const [step] = record(tr) as { slice: { content: { attrs: Record<string, unknown> }[] } }[];
    // The honest step replays; only the forged end is refused.
    expect(() => replayer.apply(state, event([step]))).not.toThrow();
    const forged = structuredClone(step!);
    forged.slice.content[1]!.attrs.nodeId = O1;
    expect(() => replayer.apply(state, event([forged]))).toThrow(/open_end_block/);
  });

  it("refuses an id that a block of the document already has, in any letter case (block_identity)", () => {
    const end = (state: EditStepsV4Document) => state.doc.content.size;
    const newBlock = (state: EditStepsV4Document, id: string) => [
      {
        stepType: "replace",
        from: end(state),
        to: end(state),
        slice: { content: [{ type: "paragraph", attrs: { nodeId: null } }] },
      },
      { stepType: "attr", pos: end(state), attr: "nodeId", value: id },
    ];
    const state = buildRich();
    expect(() => replayer.toCanonical(replayer.apply(state, event(newBlock(state, P1))))).toThrow(
      /block_identity/,
    );
    const upper = replayer.load({
      schemaVersion: 4,
      nodes: [{ type: "paragraph", id: P1.toUpperCase(), children: [] }],
      sources: [],
    } as unknown as JcsJsonValue);
    expect(() => replayer.toCanonical(replayer.apply(upper, event(newBlock(upper, P1))))).toThrow(
      /block_identity/,
    );
    // A fresh id is accepted, so the refusal is the duplicate.
    expect(() =>
      replayer.toCanonical(replayer.apply(upper, event(newBlock(upper, P2)))),
    ).not.toThrow();
  });
});

// UGOVOR-FUSNOTA-CONTENT (v4 §3.3): `content` is an attribute of the footnote
// atom, carried by the step, the replay and the canonical document unchanged.
describe("ductus-edit-steps-v4 footnote content", () => {
  const content = [
    { marks: [], text: "Usp. ", type: "text" },
    { sourceId: S1, type: "citation" },
    {
      marks: ["italic", { href: "https://primjer.invalid/izvor", type: "link" }],
      text: "izmišljeni pregled",
      type: "text",
    },
    { marks: [], text: ".", type: "text" },
  ];
  const withText = () =>
    play(zero(), (tr) => tr.insert(1, schema.text("Odlomak s bilješkom."))).state;

  it("replays a footnote with content as ProseMirror writes it, and keeps it in the document", () => {
    const { steps, state } = play(withText(), (tr) =>
      tr.insert(
        inside(tr.doc, P0) + tr.doc.nodeAt(0)!.content.size,
        schema.nodes.footnote!.create({ text: "Usp. izmišljeni pregled.", content }),
      ),
    );
    expect(JSON.stringify(steps)).toContain('"content":[');
    const canonical = replayer.toCanonical(state) as { nodes: { children: unknown[] }[] };
    expect(canonical.nodes[0]!.children.at(-1)).toEqual({
      content,
      text: "Usp. izmišljeni pregled.",
      type: "footnote",
    });
    // Changing a run of the note is a replace of the atom's one position (§9 t. 3).
    const changed = play(state, (tr) => {
      const pos = inside(tr.doc, P0) + tr.doc.nodeAt(0)!.content.size - 1;
      tr.setNodeMarkup(pos, null, {
        text: "Usp. drugi pregled.",
        content: [content[0], content[1], { ...content[2], text: "drugi pregled" }, content[3]],
      });
    }).state;
    expect(JSON.stringify(replayer.toCanonical(changed))).toContain('"text":"drugi pregled"');
  });

  it("refuses a footnote whose text is not the plain form of its content", () => {
    const state = withText();
    const end = inside(state.doc, P0) + state.doc.nodeAt(0)!.content.size;
    const step = {
      stepType: "replace",
      from: end,
      to: end,
      slice: { content: [{ content, text: "Drukčiji tekst.", type: "footnote" }] },
    };
    expect(() => replayer.apply(state, event([step]))).toThrow(/invalid_value/);
  });
});
