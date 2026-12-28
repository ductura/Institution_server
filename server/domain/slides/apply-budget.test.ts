// F4S-REPLAY: `applySlideSteps` validates and measures the whole deck once per
// event, not once per step, and still gives the verdict `applySlideStep`
// gives step by step. Invented decks and texts only.
import * as fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { canonicalizeJcs } from "../forensics/index.ts";

import {
  MAX_SLIDES_SNAPSHOT_BYTES,
  applySlideStep,
  applySlideSteps,
  parseSlideSteps,
  slideNodeSha256,
  slideTextSha256,
  validateSlidesDocument,
  type ApplySlideSteps,
  type SlideStep,
  type SlidesDocument,
} from "./index.ts";

// What `applySlideSteps` hands to its two costly calls: the JCS text it writes
// and the text it gives the validator. Counting only; both run unchanged.
const work = vi.hoisted(() => ({ jcs: 0, validated: 0 }));

vi.mock("../forensics/index.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../forensics/index.ts")>();
  return {
    ...original,
    canonicalizeJcs: (value: Parameters<typeof original.canonicalizeJcs>[0]) => {
      const text = original.canonicalizeJcs(value);
      work.jcs += text.length;
      return text;
    },
  };
});

vi.mock("./model/index.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("./model/index.ts")>();
  return {
    ...original,
    validateSlidesDocument: (value: unknown) => {
      JSON.stringify(value, (_, field: unknown) => {
        if (typeof field === "string") work.validated += field.length;
        return field;
      });
      return original.validateSlidesDocument(value);
    },
  };
});

const hex = (n: number) => n.toString(16).padStart(12, "0");
const slideId = (n: number) => `00000000-0000-4000-8000-${hex(n)}`;
const blockId = (n: number) => `00000000-0000-4000-9000-${hex(n)}`;
const bytes = (doc: SlidesDocument) => Buffer.byteLength(canonicalizeJcs(doc), "utf8");

/** Invented text of `length` code points, no white space at either end. */
function invented(length: number, letter = "a"): string {
  return `Izmisljeno${letter.repeat(Math.max(0, length - 10))}`.slice(0, length);
}

/** A deck of 100 slides, 700 paragraphs of 2000 code points and notes filling it to about `target` bytes. */
function bigDeck(target: number): SlidesDocument {
  const slide = (n: number, notes?: string) => ({
    id: slideId(n),
    layout: "titleContent" as const,
    blocks: [
      {
        type: "heading" as const,
        id: blockId(n * 10),
        slot: "title" as const,
        text: invented(190),
      },
      ...Array.from({ length: 7 }, (_, k) => ({
        type: "paragraph" as const,
        id: blockId(n * 10 + k + 1),
        slot: "body" as const,
        text: invented(2000),
      })),
    ],
    ...(notes === undefined ? {} : { notes }),
  });
  const bare = {
    documentKind: "slides",
    schemaVersion: 1,
    slides: Array.from({ length: 100 }, (_, n) => slide(n)),
  };
  const room = target - bytes(bare as SlidesDocument) - 100 * `,"notes":""`.length;
  // Two UTF-8 bytes per "č": notes of `room / 200` code points on each slide.
  const notes = invented(Math.min(4000, Math.floor(room / 200)), "č");
  const doc = { ...bare, slides: Array.from({ length: 100 }, (_, n) => slide(n, notes)) };
  const valid = validateSlidesDocument(doc);
  if (!valid.ok) throw new Error(JSON.stringify(valid.errors.slice(0, 3)));
  return valid.doc;
}

/** The step-by-step reference: each step checked on the whole result by `applySlideStep`. */
function stepByStep(doc: SlidesDocument, steps: readonly SlideStep[]): ApplySlideSteps {
  let current = doc;
  for (let index = 0; index < steps.length; index += 1) {
    const applied = applySlideStep(current, steps[index]!);
    if (!applied.ok) return { ok: false, error: applied.error, index };
    current = applied.doc;
  }
  return { ok: true, doc: current };
}

function steps(raw: unknown[]): SlideStep[] {
  const parsed = parseSlideSteps(raw);
  if (!parsed.ok) throw new Error(`fixture steps refused: ${parsed.error}`);
  return parsed.steps;
}

/** 1000 cheap steps: insert one letter at the start of a heading and remove it again. */
function cheapPairs(doc: SlidesDocument): SlideStep[] {
  const target = { slideId: doc.slides[0]!.id, blockId: doc.slides[0]!.blocks[0]!.id };
  return steps(
    Array.from({ length: 1000 }, (_, k) =>
      k % 2 === 0
        ? { type: "textEdit", ...target, from: 0, to: 0, insert: "X" }
        : {
            type: "textEdit",
            ...target,
            from: 0,
            to: 1,
            insert: "",
            removedSha256: slideTextSha256("X"),
          },
    ),
  );
}

describe("applySlideSteps over a large deck (F4S-REPLAY)", () => {
  it("applies 1000 cheap steps over a deck of about 2 MiB in under 2 s", () => {
    const doc = bigDeck(2_000_000);
    expect(bytes(doc)).toBeGreaterThan(1_900_000);
    expect(bytes(doc)).toBeLessThanOrEqual(MAX_SLIDES_SNAPSHOT_BYTES);
    const event = cheapPairs(doc);
    const started = performance.now();
    const applied = applySlideSteps(doc, event);
    const elapsed = performance.now() - started;
    expect(applied.ok).toBe(true);
    if (applied.ok) expect(canonicalizeJcs(applied.doc)).toBe(canonicalizeJcs(doc));
    expect(elapsed).toBeLessThan(2_000);
  });

  it("refuses a step that crosses the snapshot cap at the same index and code as step by step", () => {
    const full = bigDeck(MAX_SLIDES_SNAPSHOT_BYTES - 500);
    // The last slide without notes: setting them is the step that meets the cap.
    const last = { ...full.slides[99]! };
    delete last.notes;
    const doc: SlidesDocument = { ...full, slides: [...full.slides.slice(0, 99), last] };
    // Notes of n "č" take `,"notes":"…"`: 11 bytes and two per letter.
    const room = MAX_SLIDES_SNAPSHOT_BYTES - bytes(doc) - 11;
    const fits = Math.floor(room / 2);
    expect(fits).toBeLessThan(4000);
    const outcomes: string[] = [];
    for (const length of [fits - 1, fits, fits + 1, fits + 2]) {
      const event = steps([
        { type: "notesSet", slideId: last.id, notes: "č".repeat(length) },
        { type: "notesSet", slideId: last.id, notes: "Kratko" },
      ]);
      const incremental = applySlideSteps(doc, event);
      expect(incremental).toEqual(stepByStep(doc, event));
      outcomes.push(incremental.ok ? "ok" : `${incremental.error}@${incremental.index}`);
    }
    // The lengths straddle the cap exactly: the last two that fit, then too large.
    expect(outcomes).toEqual(["ok", "ok", "too_large@0", "too_large@0"]);
  });
});

describe("applySlideSteps gives the step-by-step verdict", () => {
  const two: SlidesDocument = {
    documentKind: "slides",
    schemaVersion: 1,
    slides: [
      {
        id: slideId(1),
        layout: "titleContent",
        blocks: [{ type: "heading", id: blockId(1), slot: "title", text: "Naslov" }],
      },
      {
        id: slideId(2),
        layout: "titleContent",
        blocks: [{ type: "paragraph", id: blockId(2), slot: "body", text: "Tekst" }],
      },
    ],
  };

  const cases: [string, unknown[]][] = [
    [
      "a block id already used on another slide",
      [
        {
          type: "blockSet",
          slideId: slideId(1),
          index: 1,
          block: { type: "paragraph", id: blockId(2), slot: "body", text: "Dva" },
        },
      ],
    ],
    [
      "a block id equal to another slide's id",
      [
        {
          type: "blockSet",
          slideId: slideId(1),
          index: 1,
          block: { type: "paragraph", id: slideId(2), slot: "body", text: "Dva" },
        },
      ],
    ],
    [
      "a new slide whose id is a block id",
      [{ type: "slideAdd", slideId: blockId(2), layout: "title", index: 0 }],
    ],
    [
      "a layout that puts the blocks out of order, then one that puts them back",
      [
        {
          type: "blockSet",
          slideId: slideId(2),
          index: 0,
          block: { type: "heading", id: blockId(3), slot: "title", text: "N" },
        },
        { type: "layoutSet", slideId: slideId(2), layout: "twoColumns" },
      ],
    ],
    [
      "removing every slide",
      [
        {
          type: "slideRemove",
          slideId: slideId(1),
          removedSha256: slideNodeSha256(two.slides[0]!),
        },
        {
          type: "slideRemove",
          slideId: slideId(2),
          removedSha256: slideNodeSha256(two.slides[1]!),
        },
      ],
    ],
    [
      "a text with white space at its end, fixed by the next step",
      [
        { type: "textEdit", slideId: slideId(1), blockId: blockId(1), from: 6, to: 6, insert: " " },
        {
          type: "textEdit",
          slideId: slideId(1),
          blockId: blockId(1),
          from: 6,
          to: 7,
          insert: "",
          removedSha256: slideTextSha256(" "),
        },
      ],
    ],
    ["moving a slide", [{ type: "slideMove", slideId: slideId(2), toIndex: 0 }]],
  ];

  it.each(cases)("%s", (_, raw) => {
    const event = steps(raw);
    expect(applySlideSteps(two, event)).toEqual(stepByStep(two, event));
  });

  it("refuses the 101st slide and the 61st image as step by step does", () => {
    const many: SlidesDocument = {
      ...two,
      slides: Array.from({ length: 100 }, (_, n) => ({
        id: slideId(100 + n),
        layout: "imageOnly",
        blocks: [],
      })),
    };
    const image = (n: number) => ({
      type: "image",
      id: blockId(500 + n),
      slot: "image",
      attachmentId: slideId(900 + n),
      attachmentSha256: "a".repeat(64),
      alt: "Izmisljena slika",
    });
    const add = steps([{ type: "slideAdd", slideId: slideId(1), layout: "title", index: 0 }]);
    expect(applySlideSteps(many, add)).toEqual(stepByStep(many, add));
    expect(applySlideSteps(many, add)).toMatchObject({ ok: false, error: "result_invalid" });
    const images = steps(
      Array.from({ length: 61 }, (_, n) => ({
        type: "blockSet",
        slideId: slideId(100 + n),
        index: 0,
        block: image(n),
      })),
    );
    expect(applySlideSteps(many, images)).toEqual(stepByStep(many, images));
    expect(applySlideSteps(many, images)).toMatchObject({
      ok: false,
      error: "result_invalid",
      index: 60,
    });
  });

  it("agrees with step by step on random events", async () => {
    const pick = fc.record({
      kind: fc.integer({ min: 0, max: 7 }),
      slide: fc.integer({ min: 1, max: 4 }),
      block: fc.integer({ min: 1, max: 4 }),
      index: fc.integer({ min: 0, max: 3 }),
      text: fc.constantFrom("A", "b ", " c", "Izmišljeno", "č\u{1f600}"),
    });
    await fc.assert(
      fc.property(fc.array(pick, { minLength: 1, maxLength: 25 }), (picks) => {
        const raw = picks.map((p) => {
          const id = slideId(p.slide);
          switch (p.kind) {
            case 0:
              return { type: "slideAdd", slideId: id, layout: "titleContent", index: p.index };
            case 1:
              return { type: "slideMove", slideId: id, toIndex: p.index };
            case 2:
              return {
                type: "layoutSet",
                slideId: id,
                layout: ["title", "titleContent", "twoColumns", "imageOnly"][p.index],
              };
            case 3:
              return {
                type: "blockSet",
                slideId: id,
                index: p.index,
                block: {
                  type: "heading",
                  id: blockId(p.block),
                  slot: "title",
                  text: p.text.trim() || "N",
                },
              };
            case 4:
              return {
                type: "blockSet",
                slideId: id,
                index: p.index,
                block: {
                  type: "paragraph",
                  id: blockId(p.block),
                  slot: ["body", "left", "title", "right"][p.index],
                  text: p.text.trim() || "P",
                },
              };
            case 5:
              return {
                type: "textEdit",
                slideId: id,
                blockId: blockId(p.block),
                from: 0,
                to: 0,
                insert: p.text,
              };
            case 6:
              return { type: "notesSet", slideId: id, notes: p.text };
            default:
              return { type: "slideAdd", slideId: blockId(p.block), layout: "title", index: 0 };
          }
        });
        const parsed = parseSlideSteps(raw);
        fc.pre(parsed.ok);
        if (!parsed.ok) return;
        expect(applySlideSteps(two, parsed.steps)).toEqual(stepByStep(two, parsed.steps));
      }),
      { numRuns: 400 },
    );
  });
});

// F4S-V4-REPLAY: one step costs about what it writes, not the slide it is on.
describe("applySlideSteps on a slide of the largest size (F4S-V4-REPLAY)", () => {
  /** Two columns of eight paragraphs of 2000 four-byte letters, and notes of 4000: the largest slide. */
  const fat = (n: number): SlidesDocument["slides"][number] => ({
    id: slideId(n),
    layout: "twoColumns",
    blocks: [
      { type: "heading", id: blockId(n * 100), slot: "title", text: invented(190) },
      ...(["left", "right"] as const).flatMap((slot, side) =>
        Array.from({ length: 8 }, (_, k) => ({
          type: "paragraph" as const,
          id: blockId(n * 100 + 1 + side * 8 + k),
          slot,
          text: "𝒜".repeat(2000),
        })),
      ),
    ],
    notes: "𝒜".repeat(4000),
  });
  const valid = validateSlidesDocument({
    documentKind: "slides",
    schemaVersion: 1,
    slides: Array.from({ length: 14 }, (_, n) => fat(n)),
  });
  if (!valid.ok) throw new Error(JSON.stringify(valid.errors.slice(0, 3)));
  const deck = valid.doc;
  const block = { slideId: slideId(0), blockId: blockId(1) };
  /** Replaces the first letter of a full paragraph, back and forth: the text never grows. */
  const swaps = (count: number) =>
    steps(
      Array.from({ length: count }, (_, k) => ({
        type: "textEdit",
        ...block,
        from: 0,
        to: 1,
        insert: k % 2 === 0 ? "X" : "𝒜",
        removedSha256: slideTextSha256(k % 2 === 0 ? "𝒜" : "X"),
      })),
    );
  /** The text `applySlideSteps` writes and validates for these steps. */
  const workOf = (event: readonly SlideStep[]) => {
    work.jcs = 0;
    work.validated = 0;
    expect(applySlideSteps(deck, event).ok).toBe(true);
    return { ...work };
  };

  it("is a deck of about 2 MiB whose slides are each the largest a slide can be", () => {
    expect(bytes(deck)).toBeGreaterThan(1_900_000);
    expect(bytes(deck)).toBeLessThanOrEqual(MAX_SLIDES_SNAPSHOT_BYTES);
  });

  it("applies 1000 steps on one of its paragraphs at the cost of the paragraph, not the slide", () => {
    const many = swaps(1000);
    const applied = applySlideSteps(deck, many);
    expect(applied.ok).toBe(true);
    if (applied.ok) expect(canonicalizeJcs(applied.doc)).toBe(canonicalizeJcs(deck));
    const started = performance.now();
    applySlideSteps(deck, many);
    expect(performance.now() - started).toBeLessThan(2_000);
    // Counted, not timed: the difference of two calls is what 998 steps cost,
    // without the validation done once per call.
    const two = workOf(many.slice(0, 2));
    const all = workOf(many);
    const jcsPerStep = (all.jcs - two.jcs) / 998;
    const validatedPerStep = (all.validated - two.validated) / 998;
    const slide = deck.slides[0]!;
    const paragraph = slide.blocks.find((candidate) => candidate.id === block.blockId)!;
    if (paragraph.type !== "paragraph") throw new Error("fixture: not a paragraph");
    // A step measures the block it wrote and the slide's own fields (the notes),
    // and validates the written text. Twice that is the margin; measuring or
    // validating the other fifteen paragraphs again is far past it.
    const written =
      canonicalizeJcs(paragraph).length + canonicalizeJcs({ ...slide, blocks: [] }).length;
    expect(jcsPerStep).toBeGreaterThan(canonicalizeJcs(paragraph).length / 2);
    expect(jcsPerStep).toBeLessThan(2 * written);
    expect(validatedPerStep).toBeGreaterThan(paragraph.text.length / 2);
    expect(validatedPerStep).toBeLessThan(2 * paragraph.text.length);
  });

  it("refuses a paragraph past its limit at the same index and code as step by step", () => {
    const event = steps([
      ...swaps(3).map((step) => step as unknown),
      { type: "textEdit", ...block, from: 0, to: 0, insert: "Y" },
      { type: "notesSet", slideId: slideId(1), notes: "Kratko" },
    ]);
    const incremental = applySlideSteps(deck, event);
    expect(incremental).toEqual(stepByStep(deck, event));
    expect(incremental).toMatchObject({ ok: false, error: "result_invalid", index: 3 });
  });

  it("gives the step-by-step document for steps on several slides", () => {
    const event = steps([
      ...swaps(2).map((step) => step as unknown),
      { type: "notesSet", slideId: slideId(2), notes: "Kratke izmisljene biljeske" },
      { type: "slideMove", slideId: slideId(3), toIndex: 0 },
      {
        type: "blockRemove",
        slideId: slideId(4),
        blockId: blockId(401),
        removedSha256: slideNodeSha256(deck.slides[4]!.blocks[1]!),
      },
      { type: "layoutSet", slideId: slideId(5), layout: "title" },
    ]);
    expect(applySlideSteps(deck, event)).toEqual(stepByStep(deck, event));
  });
});
