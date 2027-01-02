// @vitest-environment node
import { createHash } from "node:crypto";

import { type Node as PmNode } from "@tiptap/pm/model";
import { Step, Transform } from "@tiptap/pm/transform";
import { describe, expect, it } from "vitest";

import {
  canonicalizeJcs,
  EvidenceContentNotSupportedV2,
  REVISION_ZERO_V4_JCS,
  REVISION_ZERO_V5_JCS,
  REVISION_ZERO_V5_SHA256,
  TABLE_CELL_ALIGN_FIELDS,
  TABLE_LOOK_FIELDS,
  TABLE_FORMULA_FIELDS,
  TABLE_NOTE_FIELDS,
  TABLE_DECIMAL_FIELDS,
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
  olderRemovedRangeForms,
  type EditStepsV4Document,
} from "./edit-steps-v4-rules.ts";
import { claimWork } from "./edit-steps-work.ts";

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

  it("the marker and the start of a list replay, and an older schema's range does (§2.16, §2.17)", () => {
    const two = play(withSecond("Stavka."), (tr) => {
      const at1 = at(tr.doc, P1);
      tr.setNodeMarkup(at1, schema.nodes.orderedItem!, { nodeId: P1 });
    }).state;
    const plain = canonicalizeJcs(replayer.toCanonical(two));
    expect(plain).not.toMatch(/listStyle|start/);
    const look = { listStyle: "lowerRomanDot", start: 4 };
    const changed = play(two, (tr) => markup(tr, P1, look));
    expect(changed.steps).toHaveLength(1);
    expect(changed.steps[0]).toMatchObject({ stepType: "replaceAround" });
    expect(canonicalOf(changed.state).nodes[1]).toMatchObject({ type: "orderedItem", ...look });
    expect(validateDocumentV5(replayer.toCanonical(changed.state)).ok).toBe(true);
    // The saved bytes hold the fields, so their hash is another; without them, the same again.
    expect(canonicalizeJcs(replayer.toCanonical(changed.state))).not.toBe(plain);
    const back = play(changed.state, (tr) =>
      markup(tr, P1, { listStyle: null, start: null }),
    ).state;
    expect(canonicalizeJcs(replayer.toCanonical(back))).toBe(plain);

    // A schema without the fields signs no key for them; a value is never left out.
    const removal = (state: EditStepsV4Document) => {
      const from = at(state.doc, P1);
      const to = from + state.doc.nodeAt(from)!.nodeSize;
      // A copy: toJSON hands out the attributes of the document itself.
      const range = structuredClone(state.doc.slice(from, to).toJSON()) as {
        content: { attrs: object }[];
      };
      for (const { attrs } of range.content) {
        Reflect.deleteProperty(attrs, "listStyle");
        Reflect.deleteProperty(attrs, "start");
        // Every schema without these two came before these as well.
        for (const field of [
          "layout",
          "definition",
          "section",
          "appendix",
          "unnumbered",
          "checked",
          "marker",
          "style",
        ]) {
          Reflect.deleteProperty(attrs, field);
        }
      }
      const removedSha256 = sha256(canonicalizeJcs(range as unknown as JcsJsonValue));
      return event([{ stepType: "replace", from, to, removedSha256 }]);
    };
    expect(canonicalOf(replayer.apply(two, removal(two))).nodes).toHaveLength(1);
    expect(() => replayer.apply(changed.state, removal(changed.state))).toThrow(
      /removed_range_hash/,
    );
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

  it("the marks of §3 come and go, and one line under the text replaces the other", () => {
    const start = play(zero(), (tr) => tr.insert(1, schema.text("kompost"))).state;
    const mark = (name: string, attrs?: Record<string, unknown>) =>
      schema.marks[name]!.create(attrs);
    const marked = play(start, (tr) => {
      tr.addMark(1, 8, mark("letterSpacing", { twips: 20 }));
      tr.addMark(1, 8, mark("textColor", { color: "blue" }));
      tr.addMark(1, 8, mark("smallCaps"));
      tr.addMark(1, 8, mark("underline"));
      tr.addMark(1, 8, mark("underlineStyle", { style: "wavy", color: "red" }));
    }).state;
    const marksOf = (state: EditStepsV4Document) =>
      (canonicalOf(state).nodes[0] as { children: { marks: unknown }[] }).children[0]!.marks;
    expect(marksOf(marked)).toEqual([
      { type: "underlineStyle", style: "wavy", color: "red" },
      "smallCaps",
      { type: "textColor", color: "blue" },
      { type: "letterSpacing", twips: 20 },
    ]);
    expect(validateDocumentV5(replayer.toCanonical(marked)).ok).toBe(true);
    // A line without a colour is written without the key, and reads back the same.
    const dotted = play(marked, (tr) =>
      tr.addMark(1, 8, mark("underlineStyle", { style: "dotted" })),
    ).state;
    expect((marksOf(dotted) as unknown[])[0]).toEqual({ type: "underlineStyle", style: "dotted" });
    expect(replayer.toCanonical(replayer.load(replayer.toCanonical(dotted)))).toEqual(
      replayer.toCanonical(dotted),
    );
    const single = play(dotted, (tr) => tr.addMark(1, 8, mark("underline"))).state;
    expect((marksOf(single) as unknown[])[0]).toBe("underline");
    const plain = play(single, (tr) => tr.removeMark(1, 8)).state;
    expect(replayer.toCanonical(plain)).toEqual(replayer.toCanonical(start));
  });

  it("the mark of an index term replays with its words and goes by removeMark (§3)", () => {
    const start = play(zero(), (tr) => tr.insert(1, schema.text("kompost"))).state;
    const marked = play(start, (tr) =>
      tr.addMark(1, 8, schema.marks.indexTerm!.create({ term: "Kompost", seeAlso: "Tlo" })),
    ).state;
    expect(canonicalOf(marked).nodes[0]).toMatchObject({
      children: [{ marks: [{ type: "indexTerm", term: "Kompost", seeAlso: "Tlo" }] }],
    });
    expect(validateDocumentV5(replayer.toCanonical(marked)).ok).toBe(true);
    expect(replayer.toCanonical(replayer.load(replayer.toCanonical(marked)))).toEqual(
      replayer.toCanonical(marked),
    );
    const plain = play(marked, (tr) => tr.removeMark(1, 8, schema.marks.indexTerm!)).state;
    expect(replayer.toCanonical(plain)).toEqual(replayer.toCanonical(start));
  });

  it("an index term with no fields is deleted and restored (§3)", () => {
    const start = play(zero(), (tr) => tr.insert(1, schema.text("kompost"))).state;
    const marked = play(start, (tr) => tr.addMark(1, 8, schema.marks.indexTerm!.create())).state;
    expect(canonicalOf(marked).nodes[0]).toMatchObject({
      children: [{ marks: [{ type: "indexTerm" }] }],
    });
    const removed = marked.doc.slice(1, 8);
    const gone = play(marked, (tr) => tr.delete(1, 8)).state;
    const back = play(gone, (tr) => tr.replace(1, 1, removed)).state;
    expect(replayer.toCanonical(back)).toEqual(replayer.toCanonical(marked));
    expect(validateDocumentV5(replayer.toCanonical(back)).ok).toBe(true);
  });

  it("layout changes by replaceAround, and a schema without it signs its range (§2.18)", () => {
    const plain = withSecond("Odlomak.");
    const layout = {
      border: { sides: ["top"], style: "single", width: 4, color: "blue" },
      firstLineIndent: 709,
      keepWithNext: true,
      lineSpacing: 150,
      tabStops: [{ align: "right", leader: "dots", position: 9072 }],
    };
    const changed = play(plain, (tr) => markup(tr, P1, { layout }));
    expect(changed.steps).toHaveLength(1);
    expect(changed.steps[0]).toMatchObject({ stepType: "replaceAround", structure: true });
    expect(canonicalOf(changed.state).nodes[1]).toMatchObject({ layout });
    const saved = replayer.toCanonical(changed.state);
    expect(validateDocumentV5(saved).ok).toBe(true);
    expect(replayer.toCanonical(replayer.load(saved))).toEqual(saved);
    const back = play(changed.state, (tr) => markup(tr, P1, { layout: null })).state;
    expect(replayer.toCanonical(back)).toEqual(replayer.toCanonical(plain));

    const removal = (state: EditStepsV4Document, without: boolean) => {
      const from = at(state.doc, P1);
      const to = from + state.doc.nodeAt(from)!.nodeSize;
      const range = structuredClone(state.doc.slice(from, to).toJSON()) as {
        content: { attrs: object }[];
      };
      if (without) {
        for (const { attrs } of range.content) {
          for (const field of ["layout", "definition", "style"]) {
            Reflect.deleteProperty(attrs, field);
          }
        }
      }
      const removedSha256 = sha256(canonicalizeJcs(range as unknown as JcsJsonValue));
      return event([{ stepType: "replace", from, to, removedSha256 }]);
    };
    // Today's client has no layout and signs no key for it; a later one signs null or the value.
    expect(canonicalOf(replayer.apply(plain, removal(plain, true))).nodes).toHaveLength(1);
    expect(canonicalOf(replayer.apply(plain, removal(plain, false))).nodes).toHaveLength(1);
    const styled = changed.state;
    expect(canonicalOf(replayer.apply(styled, removal(styled, false))).nodes).toHaveLength(1);
    // A value is never left out.
    expect(() => replayer.apply(styled, removal(styled, true))).toThrow(/removed_range_hash/);
  });

  it("the fields of §2.19 to §2.22 change by replaceAround and go by null", () => {
    const start = withSecond("Pojam");
    const section = {
      headers: { default: { left: [{ type: "chapter" }] }, first: {} },
      pageNumbering: { format: "lowerRoman", start: 3 },
      orientation: "landscape",
      gutter: 0,
    };
    const as = (type: string, attrs: object) =>
      play(start, (tr) => {
        const from = at(tr.doc, P1);
        const own = { ...tr.doc.nodeAt(from)!.attrs, ...attrs };
        const known = Object.keys(schema.nodes[type]!.spec.attrs!);
        tr.setNodeMarkup(
          from,
          schema.nodes[type]!,
          Object.fromEntries(Object.entries(own).filter(([key]) => known.includes(key))),
        );
      }).state;
    const cases: [string, object, object][] = [
      ["paragraph", {}, { definition: "term" }],
      ["heading", { level: 1 }, { section }],
      ["heading", { level: 1 }, { appendix: true }],
      ["heading", { level: 1 }, { unnumbered: true }],
      ["bulletItem", { level: 0 }, { marker: "–", checked: false }],
    ];
    for (const [type, base, fields] of cases) {
      const plain = type === "paragraph" ? start : as(type, base);
      const own = canonicalOf(plain).nodes[1]!;
      for (const key of Object.keys(fields)) expect(own).not.toHaveProperty(key);
      const changed = as(type, { ...base, ...fields });
      const saved = replayer.toCanonical(changed);
      expect(canonicalOf(changed).nodes[1]).toMatchObject({ type, ...fields });
      expect(validateDocumentV5(saved).ok, type).toBe(true);
      expect(replayer.toCanonical(replayer.load(saved))).toEqual(saved);
      const none = Object.fromEntries(Object.keys(fields).map((key) => [key, null]));
      const back = play(changed, (tr) => markup(tr, P1, none)).state;
      expect(replayer.toCanonical(back)).toEqual(replayer.toCanonical(plain));

      // A client with `layout` and without these fields signs no key for them; a value never goes unsigned.
      const removal = (state: EditStepsV4Document) => {
        const from = at(state.doc, P1);
        const to = from + state.doc.nodeAt(from)!.nodeSize;
        const range = structuredClone(state.doc.slice(from, to).toJSON()) as {
          content: { attrs: object }[];
        };
        for (const { attrs } of range.content) {
          // Every schema without these fields is also one without `style` and `unnumbered`.
          for (const key of [...Object.keys(fields), "style", "unnumbered"])
            Reflect.deleteProperty(attrs, key);
        }
        const removedSha256 = sha256(canonicalizeJcs(range as unknown as JcsJsonValue));
        return event([{ stepType: "replace", from, to, removedSha256 }]);
      };
      expect(canonicalOf(replayer.apply(plain, removal(plain))).nodes).toHaveLength(1);
      expect(() => replayer.apply(changed, removal(changed))).toThrow(/removed_range_hash/);
    }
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

/**
 * ED-POB-64-SRV-2: the optional fields of an image and a table (v5 §2.4 to
 * §2.7, §9 t. 5) and the ranges signed before the schema knew them (§11.1).
 */
const A1 = "aaaaaaaa-aaaa-4aaa-8aaa-000000000055";
const A2 = "aaaaaaaa-aaaa-4aaa-8aaa-000000000056";
const IMAGE = { type: "image", align: "left", landscape: false, widthPercent: 60 };
const TABLE = {
  type: "table",
  header: true,
  landscape: false,
  rows: [
    ["Grad", "Udio"],
    ["Izmišljeni Grad", "12"],
  ],
  stripes: false,
};
const CHART = { kind: "bar", tableId: A2, tableSha256: "0123456789abcdef".repeat(4) };
type Atom = Record<string, unknown> & { type: string };
/** Field, the atom without it, its value, another value. */
const FIELDS: [string, Atom, unknown, unknown][] = [
  ["usageRight", IMAGE, "own", "licence"],
  ["license", IMAGE, "CC BY 4.0", "CC0 1.0"],
  ["alt", IMAGE, "Stupčasti grafikon po gradovima", "Drugi opis"],
  ["columnWidths", TABLE, [60, 140], [150, 50]],
  ["widthPercent", TABLE, 60, 45],
  ["rowHeights", TABLE, [0, 24], [30, 0]],
  ["columnAligns", TABLE, ["left", "right"], ["center", "left"]],
  ["verticalAlign", TABLE, "center", "bottom"],
  [
    "cellAligns",
    TABLE,
    [{ row: 0, column: 1, horizontal: "center" }],
    [{ row: 0, column: 0, vertical: "top" }],
  ],
  ["lineStyle", TABLE, "noVertical", undefined],
  ["note", TABLE, "Podaci su izmišljeni.", "* p < 0,05"],
  ["decimalColumns", TABLE, [1], [0, 1]],
  ["wrap", IMAGE, true, undefined],
  ["chartSource", IMAGE, CHART, { ...CHART, kind: "line" }],
  ["chartSource", IMAGE, { ...CHART, kind: "scatter" }, { ...CHART, kind: "pie" }],
];

/** The canonical document v5 of a paragraph and these atoms. */
const documentOf = (...atoms: object[]) =>
  ({
    schemaVersion: 5,
    nodes: [
      { type: "paragraph", id: P0, children: [{ type: "text", text: "Uvod.", marks: [] }] },
      ...atoms,
    ],
    sources: [],
  }) as unknown as JcsJsonValue;
const hashOf = (document: JcsJsonValue) => sha256(canonicalizeJcs(document));
/** The atom as a step writes it, an absent field left out. */
const written = ({ type, id, ...fields }: Atom) => ({
  type,
  attrs: JSON.parse(JSON.stringify({ nodeId: id ?? null, ...fields })) as object,
});
/** Where the atom after the paragraph "Uvod." stands. */
const ATOM = 7;
/** The atoms' range as a client wrote it: every attribute of its schema, `null` when absent. */
const signedRange = (known: { image: string[]; table: string[] }, ...atoms: Atom[]) =>
  sha256(
    canonicalizeJcs({
      content: atoms.map(({ type, id, ...fields }) => ({
        type,
        attrs: Object.fromEntries([
          ["nodeId", id],
          ...(type === "image"
            ? ["align", "landscape", "widthPercent", "attachmentId", "attachmentSha256", "crop"]
            : ["header", "landscape", "rows", "stripes", "cellFills", "headerFill", "merges"]
          ).map((name) => [name, fields[name] ?? null]),
          ...["source", "title", ...known[type as "image" | "table"]].map((name) => [
            name,
            fields[name] ?? null,
          ]),
        ]) as object,
      })),
    } as unknown as JcsJsonValue),
  );
/** The schemas that signed, or will sign, a removed range. */
const CLIENTS: Record<string, { image: string[]; table: string[] }> = {
  "the first v5 schema": { image: [], table: [] },
  "the browser's schema with alt": { image: ["alt"], table: [] },
  "the schema with the column widths": {
    image: ["alt", "chartSource", "wrap"],
    table: ["columnWidths"],
  },
  "the schema with the look of a table": {
    image: ["alt", "chartSource", "wrap"],
    table: ["columnWidths", ...TABLE_LOOK_FIELDS],
  },
  "the schema with the alignment of cells": {
    image: ["alt", "chartSource", "wrap"],
    table: ["columnWidths", ...TABLE_LOOK_FIELDS, ...TABLE_CELL_ALIGN_FIELDS],
  },
  "the schema with the usage right of an image": {
    image: ["alt", "chartSource", "usageRight", "wrap"],
    table: ["columnWidths", ...TABLE_LOOK_FIELDS, ...TABLE_CELL_ALIGN_FIELDS],
  },
  "the schema with the licence of an image": {
    image: ["alt", "chartSource", "license", "usageRight", "wrap"],
    table: ["columnWidths", ...TABLE_LOOK_FIELDS, ...TABLE_CELL_ALIGN_FIELDS],
  },
  "the schema with every field": {
    image: ["alt", "chartSource", "license", "usageRight", "wrap"],
    table: [
      "columnWidths",
      ...TABLE_LOOK_FIELDS,
      ...TABLE_CELL_ALIGN_FIELDS,
      ...TABLE_NOTE_FIELDS,
      ...TABLE_FORMULA_FIELDS,
      ...TABLE_DECIMAL_FIELDS,
    ],
  },
};
/** The attributes of an image as the first v5 schema wrote them. */
const imageAttrs = ({ id }: { id: string }) => ({
  align: "left",
  attachmentId: null,
  attachmentSha256: null,
  crop: null,
  landscape: false,
  nodeId: id,
  source: null,
  title: null,
  widthPercent: 60,
});
const remove = (size: number, removedSha256: string, extra: object = {}) => ({
  stepType: "replace",
  from: ATOM,
  to: ATOM + size,
  removedSha256,
  ...extra,
});
const change = (removedSha256: string, atom: Atom) =>
  remove(1, removedSha256, { slice: { content: [written(atom)] } });

describe.each(FIELDS)("%s in the v5 replay (ED-POB-64-SRV-2)", (field, bare, value, other) => {
  const plain = { ...bare, id: A1 };
  const withField = { ...plain, [field]: value };

  it("a loaded document keeps the field, its bytes and its hash", () => {
    const document = documentOf(withField);
    const canonical = replayer.toCanonical(replayer.load(document));
    expect(canonical).toEqual(document);
    expect(hashOf(canonical)).toBe(hashOf(document));
    // The absent field stays absent, never `null`.
    expect(replayer.toCanonical(replayer.load(documentOf(plain)))).toEqual(documentOf(plain));
  });

  it("a step that inserts the atom with the field replays", () => {
    const state = replayer.apply(
      replayer.load(documentOf()),
      event([
        {
          stepType: "replace",
          from: ATOM,
          to: ATOM,
          slice: { content: [written({ ...bare, [field]: value })] },
        },
        { stepType: "attr", pos: ATOM, attr: "nodeId", value: A1 },
      ]),
    );
    expect(replayer.toCanonical(state)).toEqual(documentOf(withField));
  });

  it("the field is set, changed and taken away, each over the hash of the whole old atom", () => {
    const every = CLIENTS["the schema with every field"]!;
    const next =
      other === undefined ? { ...withField, title: "Naslov" } : { ...plain, [field]: other };
    let state = replayer.load(documentOf(plain));
    for (const [before, after] of [
      [plain, withField],
      [withField, next],
      [next, plain],
    ] as [Atom, Atom][]) {
      state = replayer.apply(state, event([change(signedRange(every, before), after)]));
      expect(replayer.toCanonical(state)).toEqual(documentOf(after));
    }
  });

  it("a removed value is never left out of the hash", () => {
    const state = replayer.load(documentOf(withField));
    // Signed as if the atom had no such value: by a schema without the field, and as `null`.
    for (const known of Object.values(CLIENTS)) {
      const step = remove(1, signedRange(known, plain));
      expect(() => replayer.apply(state, event([step]))).toThrow(/removed_range_hash/);
    }
    // Every schema that has the field signed the value, whichever others it lacks.
    const having = Object.values(CLIENTS).filter((known) =>
      known[bare.type as "image" | "table"].includes(field),
    );
    expect(having.length).toBeGreaterThan(0);
    for (const known of having) {
      const signed = remove(1, signedRange(known, withField));
      expect(replayer.toCanonical(replayer.apply(state, event([signed])))).toEqual(documentOf());
    }
  });
});

describe("removed images and tables signed by an older schema (ED-POB-64-SRV-2)", () => {
  const image = { ...IMAGE, id: A1 };
  const table = { ...TABLE, id: A2 };

  it.each(Object.entries(CLIENTS))("a range written by %s still replays", (_name, known) => {
    for (const atom of [image, table]) {
      const state = replayer.load(documentOf(atom));
      const next = replayer.apply(state, event([remove(1, signedRange(known, atom))]));
      expect(replayer.toCanonical(next)).toEqual(documentOf());
    }
    const both = replayer.load(documentOf(image, table));
    const next = replayer.apply(both, event([remove(2, signedRange(known, image, table))]));
    expect(replayer.toCanonical(next)).toEqual(documentOf());
  });

  it("the hashes signed before this change, as recorded then", () => {
    // Computed by the replayer's schema at main caf363c, before it had the fields.
    const recorded: [Atom, string][] = [
      [image, "972423533c463ae11b18ddc26182e1fe4fbaf00645abb959b7dd75d1a9951384"],
      [table, "95d34e33bd2e9dc2b1c0e3c5d4a43222ec3fc43bd2d08a449c9192a03adef93e"],
    ];
    for (const [atom, removedSha256] of recorded) {
      expect(signedRange(CLIENTS["the first v5 schema"]!, atom)).toBe(removedSha256);
      const state = replayer.load(documentOf(atom));
      expect(
        replayer.toCanonical(replayer.apply(state, event([remove(1, removedSha256)]))),
      ).toEqual(documentOf());
    }
  });

  it("one schema wrote the whole range: a field is on every image or on none", () => {
    const described = { ...IMAGE, id: A2, alt: "Opis" };
    const state = replayer.load(documentOf(image, described));
    const alt = signedRange(CLIENTS["the browser's schema with alt"]!, image, described);
    expect(replayer.toCanonical(replayer.apply(state, event([remove(2, alt)])))).toEqual(
      documentOf(),
    );
    const range = (first: object) =>
      sha256(
        canonicalizeJcs({
          content: [first, { ...imageAttrs(described), alt: "Opis" }].map((attrs) => ({
            type: "image",
            attrs,
          })),
        } as unknown as JcsJsonValue),
      );
    // The same writing by hand, then the mixed one no schema gives.
    expect(range({ ...imageAttrs(image), alt: null })).toBe(alt);
    expect(() => replayer.apply(state, event([remove(2, range(imageAttrs(image)))]))).toThrow(
      /removed_range_hash/,
    );
  });

  it("an image with the usage right and a paragraph lacking later fields go together", () => {
    const after = {
      type: "paragraph",
      id: A2,
      children: [{ type: "text", text: "Kraj.", marks: [] }],
    };
    const state = replayer.load(documentOf(image, after));
    // The browser may bring `usageRight` before `style`, `layout` and the rest.
    const known = CLIENTS["the schema with the usage right of an image"]!;
    const removed = sha256(
      canonicalizeJcs({
        content: [
          {
            type: "image",
            attrs: {
              ...imageAttrs(image),
              align: image.align,
              widthPercent: image.widthPercent,
              ...Object.fromEntries(known.image.map((name) => [name, null])),
            },
          },
          {
            type: "paragraph",
            attrs: { align: null, indent: null, nodeId: A2, variantGroup: null },
            content: [{ type: "text", text: "Kraj." }],
          },
        ],
      } as unknown as JcsJsonValue),
    );
    const next = replayer.apply(state, event([remove(1 + 7, removed)]));
    expect(replayer.toCanonical(next)).toEqual(documentOf());
  });

  it("so do an image with its licence and that paragraph", () => {
    const after = {
      type: "paragraph",
      id: A2,
      children: [{ type: "text", text: "Kraj.", marks: [] }],
    };
    const state = replayer.load(documentOf(image, after));
    const known = CLIENTS["the schema with the licence of an image"]!;
    const removed = sha256(
      canonicalizeJcs({
        content: [
          {
            type: "image",
            attrs: {
              ...imageAttrs(image),
              align: image.align,
              widthPercent: image.widthPercent,
              ...Object.fromEntries(known.image.map((name) => [name, null])),
            },
          },
          {
            type: "paragraph",
            attrs: { align: null, indent: null, nodeId: A2, variantGroup: null },
            content: [{ type: "text", text: "Kraj." }],
          },
        ],
      } as unknown as JcsJsonValue),
    );
    const next = replayer.apply(state, event([remove(1 + 7, removed)]));
    expect(replayer.toCanonical(next)).toEqual(documentOf());
  });

  it("another atom's hash and a missing hash are refused", () => {
    const state = replayer.load(documentOf(image));
    for (const known of Object.values(CLIENTS)) {
      const step = remove(1, signedRange(known, { ...image, widthPercent: 61 }));
      expect(() => replayer.apply(state, event([step]))).toThrow(/removed_range_hash/);
    }
    const unsigned = { stepType: "replace", from: ATOM, to: ATOM + 1 };
    expect(() => replayer.apply(state, event([unsigned]))).toThrow(/missing_field/);
  });

  it("v4 has none of the fields and takes only its own hash", () => {
    const v4 = createEditStepsV4Replayer();
    for (const [type, names] of Object.entries(CLIENTS["the schema with every field"]!)) {
      for (const name of names) {
        expect(editStepsV4Schema().nodes[type]!.spec.attrs).not.toHaveProperty(name);
        expect(editStepsV5Schema().nodes[type]!.spec.attrs).toHaveProperty(name);
      }
    }
    const document = { ...(documentOf(image) as object), schemaVersion: 4 } as JcsJsonValue;
    const [own, ...later] = Object.values(CLIENTS).map((known) => signedRange(known, image));
    expect(() => v4.apply(v4.load(document), event([remove(1, own!)]))).not.toThrow();
    for (const hash of later) {
      expect(() => v4.apply(v4.load(document), event([remove(1, hash)]))).toThrow(
        /removed_range_hash/,
      );
    }
  });
});

describe("an incomplete source (§2.12)", () => {
  const S1 = "cccccccc-cccc-4ccc-8ccc-000000000001";
  const first = { id: S1, type: "book", title: "Samo naslov" };
  const then = {
    ...first,
    year: 2020,
    doi: "10.1234/primjer",
    translator: [{ kind: "person", family: "Prevoditelj", given: "Iva" }],
  };
  const hash = (value: unknown) => sha256(canonicalizeJcs(value as JcsJsonValue));

  it("is added, filled in over the hash of its bytes, and removed", () => {
    const added = replayer.apply(zero(), event([{ stepType: "sourceSet", source: first }]));
    expect(added.sources).toEqual([first]);
    const filled = replayer.apply(
      added,
      event([{ stepType: "sourceSet", source: then, removedSha256: hash(first) }]),
    );
    const canonical = replayer.toCanonical(filled);
    expect(validateDocumentV5(canonical)).toMatchObject({ ok: true, doc: { sources: [then] } });
    expect(replayer.load(canonical).sources).toEqual([then]);
    const removed = replayer.apply(
      filled,
      event([{ stepType: "sourceRemove", sourceId: S1, removedSha256: hash(then) }]),
    );
    expect(removed.sources).toEqual([]);
  });

  it("is refused by the replay of v4", () => {
    const v4 = createEditStepsV4Replayer();
    const state = v4.load(JSON.parse(REVISION_ZERO_V4_JCS) as JcsJsonValue);
    expect(() => v4.apply(state, event([{ stepType: "sourceSet", source: first }]))).toThrow();
  });

  it("of an added type is replayed beside the old ones, whose bytes stay (§2.12.1)", () => {
    const S2 = "cccccccc-cccc-4ccc-8ccc-000000000009";
    const added = {
      id: S2,
      type: "caseLaw",
      title: "Odluka",
      court: "Sud Primjer",
      caseNumber: "Primjer-1/2020",
      decisionDate: "2020-02-29",
    };
    const old = replayer.apply(zero(), event([{ stepType: "sourceSet", source: then }]));
    const state = replayer.apply(old, event([{ stepType: "sourceSet", source: added }]));
    expect(replayer.toCanonical(state)).toMatchObject({ sources: [then, added] });
    const removed = replayer.apply(
      state,
      event([{ stepType: "sourceRemove", sourceId: S2, removedSha256: hash(added) }]),
    );
    expect(hash(replayer.toCanonical(removed))).toBe(hash(replayer.toCanonical(old)));
  });
});

describe("a citation of several sources (§2.13)", () => {
  const S1 = "cccccccc-cccc-4ccc-8ccc-000000000001";
  const S2 = "cccccccc-cccc-4ccc-8ccc-000000000002";
  const old = { sourceId: S1, locator: "7" };
  const full = {
    ...old,
    locatorKind: "chapter",
    prefix: "usp.",
    purpose: "support",
    suffix: "bilj. 3",
    suppressAuthor: true,
    also: [
      { sourceId: S2, locator: "4", locatorKind: "point", purpose: "dispute" },
      { sourceId: S1 },
    ],
  };
  const documentWith = (...citations: object[]) =>
    ({
      schemaVersion: 5,
      nodes: [
        {
          type: "paragraph",
          id: P0,
          children: [
            { type: "text", text: "Uvod.", marks: [] },
            ...citations.map((citation) => ({ type: "citation", ...citation })),
          ],
        },
      ],
      sources: [],
    }) as unknown as JcsJsonValue;
  const FROM = 6;
  const V4_NAMES = ["locator", "rq", "sourceId", "via"];
  /** The fields of a citation before `purpose`. */
  const FIVE_NAMES = [...V4_NAMES, "also", "locatorKind", "prefix", "suffix", "suppressAuthor"];
  const V5_NAMES = [...FIVE_NAMES, "purpose"];
  const signed = (names: readonly string[], ...citations: Record<string, unknown>[]) =>
    sha256(
      canonicalizeJcs({
        content: citations.map((citation) => ({
          type: "citation",
          attrs: Object.fromEntries(names.map((name) => [name, citation[name] ?? null])),
        })),
      } as unknown as JcsJsonValue),
    );
  const swap = (removedSha256: string, size: number, ...citations: object[]) => ({
    stepType: "replace",
    from: FROM,
    to: FROM + size,
    removedSha256,
    ...(citations.length > 0
      ? { slice: { content: citations.map((fields) => ({ type: "citation", ...fields })) } }
      : {}),
  });
  const after = (state: EditStepsV4Document, step: object) =>
    replayer.toCanonical(replayer.apply(state, event([step])));

  it("is loaded, written, changed and taken away with the same bytes", () => {
    for (const citation of [old, full]) {
      const document = documentWith(citation);
      expect(replayer.toCanonical(replayer.load(document))).toEqual(document);
      expect(validateDocumentV5(document).ok).toBe(true);
    }
    const plain = replayer.load(documentWith(old));
    expect(after(plain, swap(signed(V5_NAMES, old), 1, full))).toEqual(documentWith(full));
    const whole = replayer.load(documentWith(full));
    expect(after(whole, swap(signed(V5_NAMES, full), 1, old))).toEqual(documentWith(old));
    expect(after(whole, swap(signed(V5_NAMES, full), 1))).toEqual(documentWith());
  });

  it("a removed range signed by a schema without the fields still replays", () => {
    const state = replayer.load(documentWith(old, { sourceId: S2 }));
    // Computed outside this code (Python, json.dumps with sorted keys).
    const recorded = "81b67e896790f2e3bad7f6ca2f0cd7394c9fc512b0219c94db21b62c6592823e";
    expect(signed(V4_NAMES, old, { sourceId: S2 })).toBe(recorded);
    expect(after(state, swap(recorded, 2))).toEqual(documentWith());
  });

  it("a removed range signed before `purpose` still replays, unless the document holds one", () => {
    const { purpose, ...rest } = full;
    expect(purpose).toBe("support");
    // Computed outside this code (Python, json.dumps with sorted keys).
    const recorded = "f038524037e38022ef26ea1d4ca3e6e8af978ce95133209af2107b3ba7da3863";
    expect(signed(FIVE_NAMES, old, { sourceId: S2, prefix: "usp." })).toBe(recorded);
    const state = replayer.load(documentWith(old, { sourceId: S2, prefix: "usp." }));
    expect(after(state, swap(recorded, 2))).toEqual(documentWith());
    const whole = replayer.load(documentWith(full));
    expect(() => after(whole, swap(signed(FIVE_NAMES, full), 1))).toThrow(/removed_range_hash/);
    // The purpose alone is taken off and set, and its removal is signed with it.
    expect(after(whole, swap(signed(V5_NAMES, full), 1, rest))).toEqual(documentWith(rest));
  });

  it("a value the document holds is never left out, nor one field of the five alone", () => {
    const { also, ...withoutAlso } = full;
    expect(also).toBeDefined();
    const state = replayer.load(documentWith(full));
    for (const hash of [
      signed(V4_NAMES, full),
      signed(V5_NAMES, old),
      signed(V5_NAMES, withoutAlso),
      signed(V5_NAMES, { ...full, also: [...full.also].reverse() }),
    ])
      expect(() => after(state, swap(hash, 1))).toThrow(/removed_range_hash/);
    const plain = replayer.load(documentWith(old));
    const partly = V5_NAMES.filter((name) => name !== "also");
    expect(() => after(plain, swap(signed(partly, old), 1))).toThrow(/removed_range_hash/);
    // Both citations were written by one schema.
    const mixed = replayer.load(documentWith(old, full));
    expect(() => after(mixed, swap(signed(V4_NAMES, old, full), 2))).toThrow(/removed_range_hash/);
    expect(after(mixed, swap(signed(V5_NAMES, old, full), 2))).toEqual(documentWith());
  });

  it("the replay of v4 has none of the fields", () => {
    const names = Object.keys(editStepsV4Schema().nodes.citation!.spec.attrs!).sort();
    expect(names).toEqual([...V4_NAMES].sort());
  });
});

describe("an event applied in parts", () => {
  const steps = Array.from({ length: 5 }, () => ({
    stepType: "replace",
    from: 1,
    to: 1,
    slice: { content: [{ type: "text", text: "a" }] },
  }));

  it("yields before every step and gives what apply gives", () => {
    const run = replayer.applyInParts(zero(), event(steps));
    // A boundary comes before every step, its work after it, the document's work last.
    const parts: (number | void)[] = [];
    let next = run.next();
    for (; !next.done; next = run.next()) parts.push(next.value);
    expect(parts).toEqual([
      ...steps.flatMap(() => [undefined, expect.any(Number)]),
      expect.any(Number),
    ]);
    expect(next.value.doc.eq(replayer.apply(zero(), event(steps)).doc)).toBe(true);
  });

  it("yields before the hash of every form of a removed range, and refuses as apply does", () => {
    const { state } = play(zero(), (tr) => tr.insert(1, schema.text("abc")));
    const removal = [{ stepType: "replace", from: 1, to: 3, removedSha256: "0".repeat(64) }];
    const range = canonicalizeJcs(state.doc.slice(1, 3).toJSON() as JcsJsonValue);
    // Two readings of the event with today's shapes only (the range and two
    // forms each), then the same two with every form.
    const forms = [range, ...olderRemovedRangeForms(5, range)].length;
    let boundaries = 0;
    let hashes = 0;
    expect(() => {
      for (const part of replayer.applyInParts(state, event(removal))) {
        if (part === undefined) boundaries += 1;
        else if (part >= claimWork(range)) hashes += 1;
      }
    }).toThrow(/removed_range_hash/);
    expect(boundaries).toBe(4);
    expect(hashes).toBeGreaterThanOrEqual(2 * Math.min(forms, 3) + 2 * forms);
  });
});

describe("class 115: the line break (§2.23)", () => {
  const BREAK = { type: "hardBreak" };
  const children = (state: EditStepsV4Document) =>
    (canonicalOf(state).nodes[0] as { children: unknown[] }).children;
  const plain = (value: string, marks: string[] = []) => ({ type: "text", text: value, marks });
  const broken = () =>
    play(zero(), (tr) => {
      tr.insert(1, schema.text("Prvi drugi"));
      tr.replaceWith(5, 6, schema.nodes.hardBreak!.create());
    });

  it("goes in, comes back from the document and is written as the client writes it", () => {
    const { steps, state } = broken();
    expect(steps[1]).toMatchObject({ slice: { content: [BREAK] } });
    expect(children(state)).toEqual([plain("Prvi"), BREAK, plain("drugi")]);
    const canonical = replayer.toCanonical(state);
    expect(validateDocumentV5(canonical).ok).toBe(true);
    const loaded = replayer.load(JSON.parse(canonicalizeJcs(canonical)) as JcsJsonValue);
    expect(loaded.doc.eq(state.doc)).toBe(true);
  });

  it("is a removed range with its own hash", () => {
    const { state } = broken();
    const range = canonicalizeJcs(state.doc.slice(5, 6).toJSON() as JcsJsonValue);
    expect(range).toBe('{"content":[{"type":"hardBreak"}]}');
    const removed = play(state, (tr) => tr.delete(5, 6));
    expect(removed.steps[0]).toMatchObject({ removedSha256: sha256(range) });
    expect(children(removed.state)).toEqual([plain("Prvidrugi")]);
    const unsigned = [{ stepType: "replace", from: 5, to: 6 }];
    expect(() => replayer.apply(state, event(unsigned))).toThrow(/missing_field/);
  });

  it("takes no mark from a mark over the whole line, and stands in a heading", () => {
    let { state } = broken();
    const bold = [{ stepType: "addMark", from: 1, to: 11, mark: { type: "bold" } }];
    state = replayer.apply(state, event(bold));
    expect(children(state)).toEqual([plain("Prvi", ["bold"]), BREAK, plain("drugi", ["bold"])]);
    const { state: titled } = play(zero(), (tr) => {
      tr.setNodeMarkup(0, schema.nodes.heading!, { nodeId: P0, level: 1 });
      tr.insert(1, [schema.text("a"), schema.nodes.hardBreak!.create(), schema.text("b")]);
    });
    expect(children(titled)).toEqual([plain("a"), BREAK, plain("b")]);
  });

  it("is no node of the replay of v4", () => {
    expect(editStepsV4Schema().nodes).not.toHaveProperty("hardBreak");
  });
});

describe("a field (§2.32)", () => {
  const children = (state: EditStepsV4Document) =>
    (canonicalOf(state).nodes[0] as { children: unknown[] }).children;

  it.each(["date", "chapter", "pageCount", "wordCount", "title", "mentor"])(
    "%s goes in, loads again and is a removed range with its own hash",
    (field) => {
      const atom = { type: "field", field };
      const { steps, state } = play(zero(), (tr) => {
        tr.insert(1, schema.nodes.field!.create({ field }));
      });
      expect(steps[0]).toMatchObject({ slice: { content: [atom] } });
      expect(children(state)).toEqual([atom]);
      const canonical = replayer.toCanonical(state);
      expect(validateDocumentV5(canonical).ok).toBe(true);
      const loaded = replayer.load(JSON.parse(canonicalizeJcs(canonical)) as JcsJsonValue);
      expect(loaded.doc.eq(state.doc)).toBe(true);
      const range = canonicalizeJcs(state.doc.slice(1, 2).toJSON() as JcsJsonValue);
      expect(range).toBe(`{"content":[{"attrs":{"field":"${field}"},"type":"field"}]}`);
      const removed = play(state, (tr) => tr.delete(1, 2));
      expect(removed.steps[0]).toMatchObject({ removedSha256: sha256(range) });
    },
  );

  it("is no node of the replay of v4", () => {
    expect(editStepsV4Schema().nodes).not.toHaveProperty("field");
  });
});

describe("the paragraph styles of the student (§9, point 10)", () => {
  const STYLE = "77777777-7777-4777-8777-000000000001";
  const styles = (name: string) => [{ align: "center", id: STYLE, name }];
  const set = (paragraphStyles: unknown, old?: unknown) => ({
    ...(paragraphStyles === null ? {} : { paragraphStyles }),
    ...(old === undefined ? {} : { removedSha256: sha256(canonicalizeJcs(old as JcsJsonValue)) }),
    stepType: "paragraphStylesSet",
  });
  const apply = (state: EditStepsV4Document, step: unknown) => replayer.apply(state, event([step]));

  it("sets, replaces and removes the list with the old list's hash", () => {
    const first = styles("Istaknuto");
    const second = styles("Naglašeno");
    const one = apply(zero(), set(first));
    expect(replayer.toCanonical(one)).toMatchObject({ paragraphStyles: first });
    expect(() => apply(one, set(second))).toThrow(/removed_range_record/);
    expect(() => apply(one, set(second, second))).toThrow(/removed_range_hash/);
    expect(() => apply(one, set(first, first))).toThrow(/not_canonical/);
    const two = apply(one, set(second, first));
    expect(replayer.toCanonical(two)).toMatchObject({ paragraphStyles: second });
    const none = apply(two, set(null, second));
    // Back to the bytes of a work that never had one.
    expect(canonicalizeJcs(replayer.toCanonical(none))).toBe(REVISION_ZERO_V5_JCS);
    expect(() => apply(none, set(null))).toThrow(/not_canonical/);
    expect(() => apply(none, set(null, second))).toThrow(/removed_range_record/);
  });

  it("hashes the document in parts as it hashes it whole, and reads it back", () => {
    const list = styles("Istaknuto");
    let state = apply(zero(), set(list));
    state = play(state, (tr) => tr.insert(1, schema.text("abc"))).state;
    const canonical = replayer.toCanonical(state);
    expect(replayer.digest(state).sha256).toBe(sha256(canonicalizeJcs(canonical)));
    expect(replayer.toCanonical(replayer.load(canonical))).toEqual(canonical);
    // The first block stays, so only the list tells the two texts apart.
    const without = apply(state, set(null, list));
    expect(replayer.digest(without).sha256).toBe(
      sha256(canonicalizeJcs(replayer.toCanonical(without))),
    );
    expect(replayer.digest(without).sha256).not.toBe(replayer.digest(state).sha256);
  });

  it("a paragraph takes a style and loses it, and a schema without it signs its range", () => {
    const plain = withSecond("Odlomak.");
    const styled = play(plain, (tr) => markup(tr, P1, { style: STYLE })).state;
    const saved = replayer.toCanonical(styled);
    expect(canonicalOf(styled).nodes[1]).toMatchObject({ style: STYLE });
    expect(validateDocumentV5(saved).ok).toBe(true);
    expect(replayer.toCanonical(replayer.load(saved))).toEqual(saved);
    const back = play(styled, (tr) => markup(tr, P1, { style: null })).state;
    expect(replayer.toCanonical(back)).toEqual(replayer.toCanonical(plain));

    const removal = (state: EditStepsV4Document, without: boolean) => {
      const from = at(state.doc, P1);
      const to = from + state.doc.nodeAt(from)!.nodeSize;
      const range = structuredClone(state.doc.slice(from, to).toJSON()) as {
        content: { attrs: object }[];
      };
      if (without) {
        for (const { attrs } of range.content) Reflect.deleteProperty(attrs, "style");
      }
      const removedSha256 = sha256(canonicalizeJcs(range as unknown as JcsJsonValue));
      return event([{ stepType: "replace", from, to, removedSha256 }]);
    };
    for (const without of [true, false]) {
      expect(canonicalOf(replayer.apply(plain, removal(plain, without))).nodes).toHaveLength(1);
    }
    expect(canonicalOf(replayer.apply(styled, removal(styled, false))).nodes).toHaveLength(1);
    // A value is never left out.
    expect(() => replayer.apply(styled, removal(styled, true))).toThrow(/removed_range_hash/);
  });

  it("is no step of a work v4", () => {
    const v4 = createEditStepsV4Replayer();
    const state = v4.load(JSON.parse(REVISION_ZERO_V4_JCS) as JcsJsonValue);
    expect(() => v4.apply(state, event([set(styles("x"))]))).toThrow(/unknown_step_type/);
  });
});

describe("the groups of the literature (§9, point 15)", () => {
  const SET = { bibliographyGroups: "sourceType", stepType: "bibliographyGroupsSet" };
  const REMOVE = { stepType: "bibliographyGroupsSet" };
  const apply = (state: EditStepsV4Document, step: unknown) => replayer.apply(state, event([step]));

  it("sets and removes the field, and refuses a step that changes nothing", () => {
    const one = apply(zero(), SET);
    expect(replayer.toCanonical(one)).toMatchObject({ bibliographyGroups: "sourceType" });
    expect(() => apply(one, SET)).toThrow(/not_canonical/);
    const none = apply(one, REMOVE);
    // Back to the bytes of a work that never had it.
    expect(canonicalizeJcs(replayer.toCanonical(none))).toBe(REVISION_ZERO_V5_JCS);
    expect(() => apply(none, REMOVE)).toThrow(/not_canonical/);
  });

  it("hashes the document in parts as it hashes it whole, and reads it back", () => {
    let state = apply(zero(), SET);
    state = play(state, (tr) => tr.insert(1, schema.text("abc"))).state;
    const canonical = replayer.toCanonical(state);
    expect(canonical).toMatchObject({ bibliographyGroups: "sourceType" });
    expect(replayer.digest(state).sha256).toBe(sha256(canonicalizeJcs(canonical)));
    expect(replayer.toCanonical(replayer.load(canonical))).toEqual(canonical);
    // The blocks stay, so only the field tells the two texts apart.
    const without = apply(state, REMOVE);
    expect(replayer.digest(without).sha256).toBe(
      sha256(canonicalizeJcs(replayer.toCanonical(without))),
    );
    expect(replayer.digest(without).sha256).not.toBe(replayer.digest(state).sha256);
  });
});

describe("the macros of the work (§9, point 11)", () => {
  const macros = (body: string) => [{ args: 0, body, name: "\\R" }];
  const set = (formulaMacros: unknown, old?: unknown) => ({
    ...(formulaMacros === null ? {} : { formulaMacros }),
    ...(old === undefined ? {} : { removedSha256: sha256(canonicalizeJcs(old as JcsJsonValue)) }),
    stepType: "formulaMacrosSet",
  });
  const apply = (state: EditStepsV4Document, step: unknown) => replayer.apply(state, event([step]));

  it("sets, replaces and removes the list with the old list's hash", () => {
    const first = macros("\\mathbb{R}");
    const second = macros("\\mathbf{R}");
    const one = apply(zero(), set(first));
    expect(replayer.toCanonical(one)).toMatchObject({ formulaMacros: first });
    expect(() => apply(one, set(second))).toThrow(/removed_range_record/);
    expect(() => apply(one, set(second, second))).toThrow(/removed_range_hash/);
    expect(() => apply(one, set(first, first))).toThrow(/not_canonical/);
    const two = apply(one, set(second, first));
    expect(replayer.toCanonical(two)).toMatchObject({ formulaMacros: second });
    const none = apply(two, set(null, second));
    // Back to the bytes of a work that never had one.
    expect(canonicalizeJcs(replayer.toCanonical(none))).toBe(REVISION_ZERO_V5_JCS);
    expect(() => apply(none, set(null))).toThrow(/not_canonical/);
    expect(() => apply(none, set(null, second))).toThrow(/removed_range_record/);
  });

  it("hashes the document in parts as it hashes it whole, and reads it back", () => {
    const list = macros("\\mathbb{R}");
    let state = apply(zero(), set(list));
    state = play(state, (tr) => tr.insert(1, schema.text("abc"))).state;
    const canonical = replayer.toCanonical(state);
    expect(canonical).toMatchObject({ formulaMacros: list });
    expect(replayer.digest(state).sha256).toBe(sha256(canonicalizeJcs(canonical)));
    expect(replayer.toCanonical(replayer.load(canonical))).toEqual(canonical);
    // The first block stays, so only the list tells the two texts apart.
    const without = apply(state, set(null, list));
    expect(replayer.digest(without).sha256).toBe(
      sha256(canonicalizeJcs(replayer.toCanonical(without))),
    );
    expect(replayer.digest(without).sha256).not.toBe(replayer.digest(state).sha256);
  });

  it("is no step of a work v4", () => {
    const v4 = createEditStepsV4Replayer();
    const state = v4.load(JSON.parse(REVISION_ZERO_V4_JCS) as JcsJsonValue);
    expect(() => v4.apply(state, event([set(macros("x"))]))).toThrow(/unknown_step_type/);
  });
});

describe("fields of a code block (v5 §2.31)", () => {
  const withAttrs = (state: EditStepsV4Document, attrs: Record<string, unknown>) => {
    const tr = new Transform(state.doc);
    tr.setNodeMarkup(0, null, { ...tr.doc.nodeAt(0)!.attrs, ...attrs });
    return { tr, steps: record(tr) };
  };
  const codeState = () => {
    let state = play(zero(), (tr) => tr.insert(1, schema.text("a = 1\nb = 2\nc = 3"))).state;
    state = play(state, (tr) => {
      tr.setNodeMarkup(0, schema.nodes.codeBlock, { nodeId: P0, language: "python" });
    }).state;
    return replayer.apply(
      state,
      event(withAttrs(state, { highlightLines: [{ from: 2, to: 3 }] }).steps),
    );
  };

  it("changes the language of a block that has highlighted lines", () => {
    const next = replayer.apply(
      codeState(),
      event(withAttrs(codeState(), { language: "java" }).steps),
    );
    expect(replayer.toCanonical(next)).toMatchObject({
      nodes: [{ language: "java", highlightLines: [{ from: 2, to: 3 }] }],
    });
  });

  it("undoes a deletion from inside a highlighted block into the next paragraph", () => {
    const before = play(codeState(), (tr) => {
      const end = tr.doc.content.size;
      tr.insert(end, schema.nodes.paragraph!.create({ nodeId: null }, schema.text("iza")));
      tr.setNodeAttribute(end, "nodeId", P1);
    }).state;
    const tr = new Transform(before.doc);
    tr.delete(9, tr.doc.content.size - 2);
    markup(tr, P0, { highlightLines: [{ from: 2, to: 2 }] });
    const deleted = replayer.apply(before, event(record(tr)));
    const undo = new Transform(tr.doc);
    undo.step(tr.steps[1]!.invert(tr.docs[1]!));
    // The deletion is undone as a client does: the divided paragraph comes
    // back without its id, which is set again afterwards. A copy, since the
    // JSON of a step shares the attributes of the document's nodes.
    const inserted = structuredClone(tr.steps[0]!.invert(tr.docs[0]!).toJSON()) as {
      slice: { content: { attrs: { nodeId: string | null } }[] };
    };
    inserted.slice.content.at(-1)!.attrs.nodeId = null;
    undo.step(Step.fromJSON(schema, inserted));
    undo.setNodeAttribute(tr.docs[0]!.child(0).nodeSize, "nodeId", P1);
    const restored = replayer.apply(deleted, event(record(undo)));
    expect(replayer.toCanonical(restored)).toEqual(replayer.toCanonical(before));
  });

  it("still refuses a line past the text of the block", () => {
    const { steps } = withAttrs(codeState(), { highlightLines: [{ from: 2, to: 4 }] });
    expect(() => replayer.toCanonical(replayer.apply(codeState(), event(steps)))).toThrow();
  });
});

describe("form of a cross reference and id of a footnote (§2.34)", () => {
  const atom = (type: string, attrs: object) => schema.nodes[type]!.create(attrs);
  const put = (state: EditStepsV4Document, pos: number, node: PmNode) =>
    play(state, (tr) => tr.insert(pos, node)).state;
  const childrenOf = (state: EditStepsV4Document, block = 0) =>
    (canonicalOf(state).nodes[block] as { children: unknown[] }).children;

  it("go in, change by a replaced atom and come off, and the document has them only as values", () => {
    let state = put(zero(), 1, atom("footnote", { text: "Bilješka.", id: X1 }));
    state = put(state, 2, atom("crossReference", { targetId: X1, form: "number" }));
    const note = { type: "footnote", text: "Bilješka.", id: X1 };
    expect(childrenOf(state)).toEqual([
      note,
      { type: "crossReference", targetId: X1, form: "number" },
    ]);
    const canonical = replayer.toCanonical(state);
    expect(validateDocumentV5(canonical).ok).toBe(true);
    expect(replayer.toCanonical(replayer.load(canonical))).toEqual(canonical);
    const changed = play(state, (tr) =>
      tr.replaceWith(2, 3, atom("crossReference", { targetId: X1, form: "page" })),
    ).state;
    expect(childrenOf(changed)[1]).toMatchObject({ form: "page" });
    const plain = play(changed, (tr) =>
      tr.replaceWith(2, 3, atom("crossReference", { targetId: X1 })),
    ).state;
    expect(childrenOf(plain)).toEqual([note, { type: "crossReference", targetId: X1 }]);
  });

  it("are signed only in a range that has a value, each apart from the other", () => {
    let state = put(zero(), 1, atom("footnote", { text: "Bilješka." }));
    state = put(state, 2, atom("crossReference", { targetId: X1, form: "page" }));
    state = put(state, 3, atom("crossReference", { targetId: X1 }));
    const range = state.doc.slice(1, 4).toJSON() as { content: { attrs: object }[] };
    const sign = (without: (attrs: Record<string, unknown>) => void) => {
      const copy = structuredClone(range);
      for (const { attrs } of copy.content) without(attrs as Record<string, unknown>);
      return sha256(canonicalizeJcs(copy as unknown as JcsJsonValue));
    };
    const remove = (removedSha256: string) =>
      replayer.apply(state, event([{ stepType: "replace", from: 1, to: 4, removedSha256 }]));
    // As the editor signs it: the unvalued form is null, the unvalued id is not there.
    const web = sign((attrs) => delete attrs.id);
    expect(childrenOf(remove(web))).toEqual([]);
    // A form the document holds is never dropped from the claim.
    const dropped = sign((attrs) => {
      delete attrs.id;
      delete attrs.form;
    });
    expect(() => remove(dropped)).toThrow(/removed_range_hash/);
  });

  it("refuses an id a footnote or a block already has, hashed in parts as whole", () => {
    const two = put(withSecond("Drugi odlomak."), 1, atom("footnote", { text: "Prva.", id: X1 }));
    expect(replayer.digest(two).sha256).toBe(sha256(canonicalizeJcs(replayer.toCanonical(two))));
    for (const id of [X1, P0, P1]) {
      const tr = new Transform(two.doc);
      tr.insert(at(tr.doc, P1) + 1, atom("footnote", { text: "Druga.", id }));
      const next = replayer.apply(two, event(record(tr)));
      expect(() => replayer.toCanonical(next), id).toThrow(/invalid_document/);
      expect(() => replayer.digest(next), id).toThrow(/invalid_document/);
    }
  });
});
