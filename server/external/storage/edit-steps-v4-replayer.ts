import { createHash } from "node:crypto";

import { Fragment } from "@tiptap/pm/model";

import {
  EDIT_STEP_FORMAT_V4,
  EDIT_STEP_FORMAT_V5,
  type EvidenceEventV5,
  type EvidenceStepReplayerV2,
} from "../../domain/index.ts";

import { blockwiseDigest } from "./edit-steps-digest.ts";
import { checkClaims, toEnd } from "./edit-steps-v1-replayer.ts";
import type { RemovedRangeClaim } from "./edit-steps-v1-rules.ts";
import {
  editStepsV4Canonical,
  editStepsV5Canonical,
  loadEditStepsV4Document,
  loadEditStepsV5Document,
  olderRemovedRangeForms,
  runEditStepsV4,
  runEditStepsV5,
  type EditStepsV4Document,
} from "./edit-steps-v4-rules.ts";
import { claimWork, eventWork, respellWork } from "./edit-steps-work.ts";

/**
 * Server replayer of `ductus-edit-steps-v4` (KR-V4-SRV, contract
 * document-schema-v4 §9 and §11). The rules are in `edit-steps-v4-rules.ts`;
 * this driver checks each claim (a removed range, an old source record,
 * the old cover the old paragraph styles or the old macros) synchronously with `node:crypto`, at the point the rules ask
 * for it, as the v1 to v3 drivers do.
 */

const sha256Hex = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

const digestOf = (toCanonical: typeof editStepsV4Canonical) =>
  blockwiseDigest<EditStepsV4Document>({
    toCanonical,
    documentOf: (state) => state.doc,
    withDocument: (state, doc) => ({ ...state, doc }),
    bare: (doc) => ({
      doc,
      sources: [],
      cover: null,
      paragraphStyles: null,
      formulaMacros: null,
      bibliographyGroups: null,
    }),
    besideDocument: (state) => [
      state.sources,
      state.cover,
      state.paragraphStyles,
      state.formulaMacros,
      state.bibliographyGroups,
    ],
  });
const digestV4 = digestOf(editStepsV4Canonical);
const digestV5 = digestOf(editStepsV5Canonical);

/** Replayer of `ductus-edit-steps-v4` for `replayEvidenceSegmentsV2`. */
export function createEditStepsV4Replayer() {
  return {
    transactionFormat: EDIT_STEP_FORMAT_V4,
    load: loadEditStepsV4Document,
    apply: (state, event: EvidenceEventV5) => toEnd(applyV4(state, event)),
    applyInParts: applyV4,
    toCanonical: editStepsV4Canonical,
    digest: digestV4,
  } satisfies EvidenceStepReplayerV2<EditStepsV4Document>;
}

/**
 * Replayer of `ductus-edit-steps-v5` (ED-OGL-POPISI-SRV-2, document-schema-v5
 * §9): the v4 rules over the schema of v5. It loads only a document v5 and
 * reads only steps of v5, as the v4 replayer only v4.
 */
export function createEditStepsV5Replayer() {
  return {
    transactionFormat: EDIT_STEP_FORMAT_V5,
    load: loadEditStepsV5Document,
    apply: (state, event: EvidenceEventV5) => toEnd(applyV5(state, event)),
    applyInParts: applyV5,
    toCanonical: editStepsV5Canonical,
    digest: digestV5,
  } satisfies EvidenceStepReplayerV2<EditStepsV4Document>;
}

type Parts<TResult> = Generator<number | void, TResult, void>;

function* applyV4(state: EditStepsV4Document, event: EvidenceEventV5): Parts<EditStepsV4Document> {
  const result = yield* checkClaims(runEditStepsV4(state, event), (claim) => claimHolds(4, claim));
  yield eventWork(state, result);
  return result;
}

/** The first forms are those of today's editor (`olderRemovedRangeForms`). */
const TODAYS_FORMS = 2;

type Reading = { result?: EditStepsV4Document; cut: boolean; failure?: unknown };

/** A caller that stops between two parts stops the event, not only its first reading. */
function* applyV5(state: EditStepsV4Document, event: EvidenceEventV5): Parts<EditStepsV4Document> {
  const read = (from: EditStepsV4Document, older: number, reading: Reading) =>
    checkClaims(runEditStepsV5(from, event), function* (claim) {
      const held = yield* claimHolds(5, claim, older);
      reading.cut ||= !held;
      return held;
    });
  const readAsWritten = function* (older: number, reading: Reading) {
    const result = yield* read(state, older, reading);
    yield eventWork(state, result);
    return result;
  };
  if (!browserParagraphDefaults(event)) return yield* readAsWritten(Infinity, { cut: false });
  // Browser v5 writes indent:0 even on an unindented paragraph. Apply
  // its exact PM defaults for boundary checks and removed-range hashes.
  // Keep the older explicit-zero spelling when that is the signed result.
  const matches = (result: EditStepsV4Document) =>
    digestV5(result).sha256 === event.afterDocumentHash;
  const readRespelled = function* (older: number): Parts<Reading> {
    const reading: Reading = { cut: false };
    try {
      const respelled = mapIndent(state, null, 0);
      yield respellWork(state.doc, respelled.doc);
      const result = mapIndent(yield* read(respelled, older, reading), 0, null);
      yield eventWork(state, result);
      if (matches(result)) reading.result = result;
    } catch {
      // The original reader below still checks every step and removal.
    }
    return reading;
  };
  // Both readings try today's shape before either walks the older ones: a
  // large range costs its length again for every older form.
  const respelled = yield* readRespelled(TODAYS_FORMS);
  if (respelled.result) return respelled.result;
  const written: Reading = { cut: false };
  try {
    written.result = yield* readAsWritten(TODAYS_FORMS, written);
    if (matches(written.result)) return written.result;
  } catch (failure) {
    written.failure = failure;
  }
  // A reading that refused no claim reads the same with every form.
  if (respelled.cut) {
    const { result } = yield* readRespelled(Infinity);
    if (result) return result;
  }
  if (written.cut) return yield* readAsWritten(Infinity, { cut: false });
  if (!written.result) throw written.failure;
  return written.result;
}

/**
 * The recorded hash is that of the claim, or of the same range as a client
 * whose schema has fewer optional fields wrote it. A missing or another
 * hash never holds. At most `older` of those other forms are tried.
 */
export function* claimHolds(
  version: 4 | 5,
  { canonical, recorded }: RemovedRangeClaim,
  older = Infinity,
): Parts<boolean> {
  yield claimWork(canonical);
  if (sha256Hex(canonical) === recorded) return true;
  let tried = 0;
  for (const form of olderRemovedRangeForms(version, canonical)) {
    yield claimWork(form);
    if (sha256Hex(form) === recorded) return true;
    tried += 1;
    if (tried >= older) break;
  }
  return false;
}

function browserParagraphDefaults(event: EvidenceEventV5): boolean {
  return event.steps.some(
    ({ slice, stepType, removedSha256 }) =>
      (stepType === "replace" && typeof removedSha256 === "string") ||
      (slice &&
        typeof slice === "object" &&
        !Array.isArray(slice) &&
        Array.isArray(slice.content) &&
        slice.content.some(
          (node) =>
            node &&
            typeof node === "object" &&
            !Array.isArray(node) &&
            node.type === "paragraph" &&
            node.attrs &&
            typeof node.attrs === "object" &&
            !Array.isArray(node.attrs) &&
            node.attrs.indent === 0 &&
            node.attrs.align === null &&
            Object.hasOwn(node.attrs, "variantGroup"),
        )),
  );
}

type PmNode = EditStepsV4Document["doc"];
type Indent = 0 | null;

/**
 * Blocks with their other spelling: `null` to 0 and back. Both directions
 * return the same objects for a block no step touched, so what is kept about
 * a block (`edit-steps-block-cache.ts`) survives the round trip.
 */
const withZero = new WeakMap<PmNode, PmNode>();
const withNull = new WeakMap<PmNode, PmNode>();

function convertIndent(node: PmNode, from: Indent, to: Indent): PmNode {
  if (node.type.name === "paragraph" && node.attrs.indent === from)
    return node.type.create({ ...node.attrs, indent: to }, node.content, node.marks);
  if (node.type.name !== "box") return node;
  let changed = false;
  const children: PmNode[] = [];
  node.forEach((child) => {
    const next = convertIndent(child, from, to);
    changed ||= next !== child;
    children.push(next);
  });
  return changed ? node.type.create(node.attrs, children, node.marks) : node;
}

function mapIndent(state: EditStepsV4Document, from: Indent, to: Indent): EditStepsV4Document {
  const [there, back] = to === 0 ? [withZero, withNull] : [withNull, withZero];
  let changed = false;
  const blocks: PmNode[] = [];
  state.doc.forEach((block) => {
    let next = there.get(block);
    if (!next) {
      next = convertIndent(block, from, to);
      there.set(block, next);
      // Only a block that spells every paragraph one way comes back as it was.
      if (next !== block && !back.has(next) && convertIndent(next, to, from).eq(block)) {
        back.set(next, block);
      }
    }
    changed ||= next !== block;
    blocks.push(next);
  });
  return changed ? { ...state, doc: state.doc.copy(Fragment.from(blocks)) } : state;
}
