import { createHash } from "node:crypto";

import {
  canonicalizeJcs,
  EDIT_STEP_FORMAT_V4,
  EDIT_STEP_FORMAT_V5,
  type EvidenceEventV3,
  type EvidenceStepReplayerV2,
} from "../../domain/index.ts";

import { refuse } from "./edit-steps-v1-rules.ts";
import {
  editStepsV4Canonical,
  editStepsV5Canonical,
  loadEditStepsV4Document,
  loadEditStepsV5Document,
  runEditStepsV4,
  runEditStepsV5,
  type EditStepsV4Document,
  type EditStepsV4Run,
} from "./edit-steps-v4-rules.ts";

/**
 * Server replayer of `ductus-edit-steps-v4` (KR-V4-SRV, contract
 * document-schema-v4 §9 and §11). The rules are in `edit-steps-v4-rules.ts`;
 * this driver checks each claim (a removed range, an old source record or
 * the old cover) synchronously with `node:crypto`, at the point the rules ask
 * for it, as the v1 to v3 drivers do.
 */

const sha256Hex = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** Replayer of `ductus-edit-steps-v4` for `replayEvidenceSegmentsV2`. */
export function createEditStepsV4Replayer(): EvidenceStepReplayerV2<EditStepsV4Document> {
  return {
    transactionFormat: EDIT_STEP_FORMAT_V4,
    load: loadEditStepsV4Document,
    apply(state, event: EvidenceEventV3) {
      return applyRun(runEditStepsV4(state, event));
    },
    toCanonical: editStepsV4Canonical,
  };
}

/**
 * Replayer of `ductus-edit-steps-v5` (ED-OGL-POPISI-SRV-2, document-schema-v5
 * §9): the v4 rules over the schema of v5. It loads only a document v5 and
 * reads only steps of v5, as the v4 replayer only v4.
 */
export function createEditStepsV5Replayer(): EvidenceStepReplayerV2<EditStepsV4Document> {
  return {
    transactionFormat: EDIT_STEP_FORMAT_V5,
    load: loadEditStepsV5Document,
    apply(state, event: EvidenceEventV3) {
      if (!browserParagraphDefaults(event)) return applyRun(runEditStepsV5(state, event));
      // Browser v5 writes indent:0 even on an unindented paragraph. Apply
      // its exact PM defaults for boundary checks and removed-range hashes.
      // Keep the older explicit-zero spelling when that is the signed result.
      try {
        const entered = mapIndent(state, null, 0);
        const result = mapIndent(applyRun(runEditStepsV5(entered, event), true), 0, null);
        if (sha256Hex(canonicalizeJcs(editStepsV5Canonical(result))) === event.afterDocumentHash)
          return result;
      } catch {
        // The original reader below still checks every step and removal.
      }
      return applyRun(runEditStepsV5(state, event));
    },
    toCanonical: editStepsV5Canonical,
  };
}

/** Runs one event, checking each claim's hash at the point the rules ask for it. */
function applyRun(run: EditStepsV4Run, browserV5 = false): EditStepsV4Document {
  for (let next = run.next(); ; next = run.next()) {
    if (next.done) {
      return next.value;
    }
    if (sha256Hex(next.value.canonical) !== next.value.recorded) {
      if (!browserV5 || !browserRemovedImage(next.value.canonical, next.value.recorded))
        refuse("removed_range_hash");
    }
  }
}

function browserParagraphDefaults(event: EvidenceEventV3): boolean {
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

function mapIndent(state: EditStepsV4Document, from: 0 | null, to: 0 | null): EditStepsV4Document {
  type Node = EditStepsV4Document["doc"];
  const convert = (node: Node): Node => {
    if (node.type.name === "paragraph" && node.attrs.indent === from)
      return node.type.create({ ...node.attrs, indent: to }, node.content, node.marks);
    if (node.type.name !== "doc" && node.type.name !== "box") return node;
    const children: Node[] = [];
    node.forEach((child) => children.push(convert(child)));
    return node.type.create(node.attrs, children, node.marks);
  };
  return { ...state, doc: convert(state.doc) };
}

// The browser's v5 image schema writes an empty alt attribute into a
// removed PM slice. This field is absent from both stored documents and
// older clients. Never accept a missing or unverified removed-range hash.
function browserRemovedImage(text: string, recorded: unknown): boolean {
  const slice = JSON.parse(text) as { content?: { type: string; attrs?: Record<string, null> }[] };
  if (!Array.isArray(slice?.content)) return false;
  let changed = false;
  for (const node of slice.content)
    if (node?.type === "image" && node.attrs && !Object.hasOwn(node.attrs, "alt")) {
      node.attrs.alt = null;
      changed = true;
    }
  return changed && sha256Hex(canonicalizeJcs(slice)) === recorded;
}
