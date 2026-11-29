// SRV-V13-KORACI-SLAJD (val 13): applies `ductus-slide-steps-v1` steps to a
// slides document. Pure and atomic: the input is never changed, a refused step
// leaves no trace, and the result is always a document the validator accepts
// (so every limit of the contract holds after every step). Nothing is skipped
// and nothing is repaired: a step that does not fit the document is refused.
import { createHash } from "node:crypto";

import { canonicalizeJcs } from "../forensics/index.ts";

import {
  LAYOUT_SLOTS,
  MAX_DOCUMENT_BLOCKS,
  MAX_DOCUMENT_IMAGES,
  MAX_SLIDES,
  MAX_SLIDES_SNAPSHOT_BYTES,
  SLIDES_DOCUMENT_KIND,
  SLIDES_SCHEMA_VERSION,
  type Slide,
  type SlideBlock,
  type SlideStep,
  type SlidesDocument,
  validateSlidesDocument,
} from "./model/index.ts";
import { slideTextSha256 } from "./step-hash.ts";

export type ApplySlideStepErrorCode =
  | "document_invalid"
  | "slide_not_found"
  | "slide_exists"
  | "block_not_found"
  | "index_out_of_range"
  | "range_invalid"
  | "hash_mismatch"
  | "target_invalid"
  | "no_change"
  | "result_invalid"
  | "too_large";

export type ApplySlideStep =
  { ok: true; doc: SlidesDocument } | { ok: false; error: ApplySlideStepErrorCode };
export type ApplySlideSteps =
  { ok: true; doc: SlidesDocument } | { ok: false; error: ApplySlideStepErrorCode; index: number };

/** SHA-256 (lowercase hex) of the JCS text of a slide or a block: the `removedSha256` of a removal. */
export function slideNodeSha256(node: Slide | SlideBlock): string {
  return createHash("sha256").update(canonicalizeJcs(node), "utf8").digest("hex");
}

type Fail = { error: ApplySlideStepErrorCode };

function fail(error: ApplySlideStepErrorCode): Fail {
  return { error };
}

function isFail(value: unknown): value is Fail {
  return typeof value === "object" && value !== null && "error" in value;
}

/** Applies one step to a draft (a deep copy that the caller owns). */
function mutate(doc: SlidesDocument, step: SlideStep): Fail | null {
  const slides = doc.slides;
  const at = slides.findIndex((slide) => slide.id === step.slideId);

  if (step.type === "slideAdd") {
    if (at !== -1) return fail("slide_exists");
    if (step.index > slides.length) return fail("index_out_of_range");
    slides.splice(step.index, 0, { id: step.slideId, layout: step.layout, blocks: [] });
    return null;
  }
  if (at === -1) return fail("slide_not_found");
  const slide = slides[at]!;

  switch (step.type) {
    case "slideRemove": {
      if (slideNodeSha256(slide) !== step.removedSha256) return fail("hash_mismatch");
      slides.splice(at, 1);
      return null;
    }
    case "slideMove": {
      if (step.toIndex >= slides.length) return fail("index_out_of_range");
      if (step.toIndex === at) return fail("no_change");
      slides.splice(at, 1);
      slides.splice(step.toIndex, 0, slide);
      return null;
    }
    case "layoutSet": {
      const slots = LAYOUT_SLOTS[step.layout] as readonly string[];
      // Blocks are never dropped or moved to another slot to make a layout fit.
      if (slide.blocks.some((block) => !slots.includes(block.slot))) return fail("target_invalid");
      slide.layout = step.layout;
      return null;
    }
    case "blockSet": {
      const old = slide.blocks.findIndex((block) => block.id === step.block.id);
      // `index` counts the blocks after the one with the same id (if any) is taken out.
      if (old !== -1) slide.blocks.splice(old, 1);
      if (step.index > slide.blocks.length) return fail("index_out_of_range");
      slide.blocks.splice(step.index, 0, step.block);
      return null;
    }
    case "blockRemove": {
      const old = slide.blocks.findIndex((block) => block.id === step.blockId);
      if (old === -1) return fail("block_not_found");
      if (slideNodeSha256(slide.blocks[old]!) !== step.removedSha256) return fail("hash_mismatch");
      slide.blocks.splice(old, 1);
      return null;
    }
    case "textEdit": {
      const block = slide.blocks.find((candidate) => candidate.id === step.blockId);
      if (block === undefined) return fail("block_not_found");
      const hasItem = step.item !== undefined;
      if (block.type === "image") return fail("target_invalid");
      if ((block.type === "list") !== hasItem) return fail("target_invalid");
      let current: string;
      if (block.type === "list") {
        const item = block.items[step.item!];
        if (item === undefined) return fail("index_out_of_range");
        current = item;
      } else {
        current = block.text;
      }
      const points = Array.from(current);
      if (step.to > points.length) return fail("range_invalid");
      const removed = points.slice(step.from, step.to).join("");
      if (step.removedSha256 !== undefined && slideTextSha256(removed) !== step.removedSha256) {
        return fail("hash_mismatch");
      }
      const next =
        points.slice(0, step.from).join("") + step.insert + points.slice(step.to).join("");
      if (next === current) return fail("no_change");
      if (block.type === "list") block.items[step.item!] = next;
      else block.text = next;
      return null;
    }
    case "notesSet": {
      slide.notes = step.notes;
      return null;
    }
    case "notesRemove": {
      if (slide.notes === undefined) return fail("target_invalid");
      if (slideTextSha256(slide.notes) !== step.removedSha256) return fail("hash_mismatch");
      delete slide.notes;
      return null;
    }
  }
}

/** JCS bytes of a document with no slide: the frame every slide is written into. */
const FRAME_BYTES = Buffer.byteLength(
  canonicalizeJcs({
    documentKind: SLIDES_DOCUMENT_KIND,
    schemaVersion: SLIDES_SCHEMA_VERSION,
    slides: [],
  }),
  "utf8",
);

/**
 * The JCS sizes a call has measured (F4S-V4-REPLAY): of each block, and of
 * each slide from its own fields and its blocks' sizes. A step drops the
 * entries of what it changed, so only that is measured again.
 */
type Sizes = { blocks: WeakMap<SlideBlock, number>; slides: WeakMap<Slide, number> };

function blockBytes(block: SlideBlock, sizes: Sizes): number {
  let bytes = sizes.blocks.get(block);
  if (bytes === undefined) {
    bytes = Buffer.byteLength(canonicalizeJcs(block), "utf8");
    sizes.blocks.set(block, bytes);
  }
  return bytes;
}

/**
 * JCS bytes of a slide: its fields with `blocks: []`, plus, inside the
 * brackets, each block's JCS bytes joined by one comma.
 */
function slideBytes(slide: Slide, sizes: Sizes): number {
  let bytes = sizes.slides.get(slide);
  if (bytes === undefined) {
    bytes =
      Buffer.byteLength(canonicalizeJcs({ ...slide, blocks: [] }), "utf8") +
      Math.max(0, slide.blocks.length - 1);
    for (const block of slide.blocks) bytes += blockBytes(block, sizes);
    sizes.slides.set(slide, bytes);
  }
  return bytes;
}

/**
 * JCS bytes of `doc`, from the JCS bytes of each slide: `[` and `]` are in the
 * frame, and slides are joined by one comma.
 */
function documentBytes(doc: SlidesDocument, sizes: Sizes): number {
  let total = FRAME_BYTES + Math.max(0, doc.slides.length - 1);
  for (const slide of doc.slides) total += slideBytes(slide, sizes);
  return total;
}

/** Drops the sizes of what `step` changed in the draft (after `mutate`). */
function forget(draft: SlidesDocument, step: SlideStep, sizes: Sizes): void {
  const slide = draft.slides.find((candidate) => candidate.id === step.slideId);
  if (slide === undefined) return;
  sizes.slides.delete(slide);
  if (step.type === "textEdit") {
    const block = slide.blocks.find((candidate) => candidate.id === step.blockId);
    if (block !== undefined) sizes.blocks.delete(block);
  }
}

function idsOf(slide: Slide): string[] {
  return [slide.id, ...slide.blocks.map((block) => block.id)];
}

/** The id of the block whose content a step writes, if any. */
function writtenBlockId(step: SlideStep): string | null {
  if (step.type === "textEdit") return step.blockId;
  if (step.type === "blockSet") return step.block.id;
  return null;
}

/**
 * A stand-in for a block a step did not write: the same type, id and slot,
 * with the shortest text the validator accepts. The block was valid before
 * the step and its content is unchanged, so its own text checks hold; what
 * the slide's rules read of it (type, id, slot, place) is kept.
 */
function standIn(block: SlideBlock): SlideBlock {
  if (block.type === "heading" || block.type === "paragraph") return { ...block, text: "x" };
  if (block.type === "list") return { ...block, items: ["x"] };
  return block; // an image: a few short fields, checked as they are
}

/**
 * Whether the draft after one step is a document the validator accepts, given
 * that it was one before the step (F4S-REPLAY, F4S-V4-REPLAY). A step changes
 * one slide (or removes one), so only that slide is validated again, on its
 * own, by the same validator, and only what the step wrote is read in full:
 * the block a `textEdit` or `blockSet` writes and the notes a `notesSet`
 * writes. Every other block and the unchanged notes enter as stand-ins, so the
 * slide's rules (layout, slots, order, capacity, ids) are judged on the real
 * structure while one step costs about its own size, not its slide's. What
 * ties slides together is checked over the whole document: the number of
 * slides, that an id a step adds is unique across slides, and the block and
 * image totals.
 */
function stillValid(draft: SlidesDocument, step: SlideStep): boolean {
  const slides = draft.slides;
  if (slides.length < 1 || slides.length > MAX_SLIDES) return false;
  if (step.type !== "slideRemove") {
    const at = slides.findIndex((slide) => slide.id === step.slideId);
    if (at === -1) return false;
    const slide = slides[at]!;
    const written = writtenBlockId(step);
    const notes =
      slide.notes === undefined ? {} : { notes: step.type === "notesSet" ? slide.notes : "x" };
    const alone = validateSlidesDocument({
      documentKind: SLIDES_DOCUMENT_KIND,
      schemaVersion: SLIDES_SCHEMA_VERSION,
      slides: [
        {
          id: slide.id,
          layout: slide.layout,
          blocks: slide.blocks.map((block) => (block.id === written ? block : standIn(block))),
          ...notes,
        },
      ],
    });
    if (!alone.ok) return false;
    // Only a new slide and a written block bring an id the other slides may hold.
    if (step.type === "slideAdd" || step.type === "blockSet") {
      const own = new Set(step.type === "slideAdd" ? idsOf(slide) : [step.block.id]);
      for (let index = 0; index < slides.length; index += 1) {
        if (index !== at && idsOf(slides[index]!).some((id) => own.has(id))) return false;
      }
    }
  }
  let blocks = 0;
  let images = 0;
  for (const slide of slides) {
    blocks += slide.blocks.length;
    for (const block of slide.blocks) if (block.type === "image") images += 1;
  }
  return blocks <= MAX_DOCUMENT_BLOCKS && images <= MAX_DOCUMENT_IMAGES;
}

/**
 * Applies steps in order, all or nothing. `doc` is revalidated first (a
 * document the validator refuses is `document_invalid`), the work is done on
 * a copy, and the result is validated again: the returned document is always
 * valid and is a fresh object that shares nothing with `doc` or the steps.
 * The first refused step is reported with its index.
 *
 * Every intermediate document is still held to the validator and to the
 * snapshot cap, so a later step never sees a state the contract forbids and
 * the verdict is the one `applySlideStep` gives step by step. But the full
 * validation and the full JCS are done once per call, not once per step
 * (F4S-REPLAY): after a step only what it wrote is validated and measured
 * again (F4S-V4-REPLAY), which keeps the replay of one event bounded by the
 * size of the event, not by its steps times the size of a slide or the
 * document.
 */
export function applySlideSteps(doc: SlidesDocument, steps: readonly SlideStep[]): ApplySlideSteps {
  const start = validateSlidesDocument(doc);
  if (!start.ok) return { ok: false, error: "document_invalid", index: 0 };
  const draft: SlidesDocument = start.doc; // a fresh copy built by the validator
  if (steps.length === 0) return { ok: true, doc: draft };
  const sizes: Sizes = { blocks: new WeakMap(), slides: new WeakMap() };
  for (let index = 0; index < steps.length; index += 1) {
    // Steps may share objects with the caller (a block): copy before it enters the draft.
    const step = structuredClone(steps[index]!);
    const refused = mutate(draft, step);
    if (isFail(refused)) return { ok: false, error: refused.error, index };
    forget(draft, step, sizes);
    if (!stillValid(draft, step)) return { ok: false, error: "result_invalid", index };
    // The snapshot cap is not a structural rule of the validator; a document
    // that `verifySlidesSnapshot` would refuse as too large is never a result.
    if (documentBytes(draft, sizes) > MAX_SLIDES_SNAPSHOT_BYTES) {
      return { ok: false, error: "too_large", index };
    }
  }
  // Once per call, the whole document again: a fresh copy, and a last guard.
  const checked = validateSlidesDocument(draft);
  if (!checked.ok) return { ok: false, error: "result_invalid", index: steps.length - 1 };
  return { ok: true, doc: checked.doc };
}

/**
 * Applies one step, checking the whole result with the validator and the
 * full JCS: the step-by-step reference `applySlideSteps` is held to.
 */
export function applySlideStep(doc: SlidesDocument, step: SlideStep): ApplySlideStep {
  const start = validateSlidesDocument(doc);
  if (!start.ok) return { ok: false, error: "document_invalid" };
  const draft = start.doc;
  const refused = mutate(draft, structuredClone(step));
  if (isFail(refused)) return { ok: false, error: refused.error };
  const checked = validateSlidesDocument(draft);
  if (!checked.ok) return { ok: false, error: "result_invalid" };
  if (Buffer.byteLength(canonicalizeJcs(checked.doc), "utf8") > MAX_SLIDES_SNAPSHOT_BYTES) {
    return { ok: false, error: "too_large" };
  }
  return { ok: true, doc: checked.doc };
}
