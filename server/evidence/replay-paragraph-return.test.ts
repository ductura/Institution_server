import { createHash } from "node:crypto";
import { Transform } from "@tiptap/pm/transform";
import { beforeAll, expect, it } from "vitest";
import { buildV4Work } from "../../test-support/v4-work/index.ts";
import {
  canonicalEvidenceSegmentV2,
  canonicalizeJcs,
  type EvidenceSegmentV2,
  type EvidenceStepV2,
} from "../domain/index.ts";
import { createEditStepsV4Replayer, editStepJsonV4 } from "../external/storage/index.ts";
import { matchesParagraphReturn } from "./replay-paragraph-return.ts";

const old = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const fresh = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const replay = createEditStepsV4Replayer();

// Build real V4 steps with the editor, including the second step assigning
// an ID to the paragraph. Hash even the negative examples from scratch.
async function record(variation = "") {
  const work = await buildV4Work({ texts: ["Prvi."] });
  const first = JSON.parse(work.segments[0]!) as EvidenceSegmentV2;
  const scope = {
    institutionId: "ustanova",
    documentId: first.documentId,
    ownerId: "student",
    packageId: "paket",
  };
  const start = replay.load(JSON.parse(work.documents[1]!));
  let doc = start.doc;
  const { schema } = doc.type;
  const segments = [work.segments[0]!];
  let before = first.finalDocumentHash;
  for (let revision = 2; revision <= 5; revision++) {
    const target = revision === 5;
    const tr = new Transform(doc);
    const end = tr.doc.content.size;
    if (revision === 3) tr.delete(doc.child(0).nodeSize, end);
    else if (revision === 4) {
      tr.insert(end - 1, schema.text(" Novo."));
    } else {
      const bold = target && variation === "lost marks" ? [] : [schema.marks.bold!.create()];
      const text = target && variation === "other text" ? "Treći." : "Drugi.";
      tr.insert(end, schema.nodes.paragraph!.create({ nodeId: null }, schema.text(text, bold)));
      tr.setNodeAttribute(end, "nodeId", target ? fresh : old);
      if (target && variation === "other edit") tr.insert(1, schema.text("X"));
    }
    const steps = tr.steps.map((step, i) => {
      const value = editStepJsonV4(step.toJSON()) as EvidenceStepV2;
      if (revision === 3)
        value.removedSha256 = sha(
          canonicalizeJcs(tr.docs[i]!.slice(value.from as number, value.to as number).toJSON()),
        );
      return value;
    });
    doc = tr.doc;
    const after = sha(canonicalizeJcs(replay.toCanonical({ ...start, doc })));
    const sequence = revision + (variation === "gap" && revision >= 4 ? 1 : 0);
    segments.push(
      canonicalEvidenceSegmentV2({
        ...first,
        segmentId: "odsjecak-" + String(revision),
        sequenceFrom: sequence,
        sequenceTo: sequence,
        initialDocumentHash: before,
        finalDocumentHash: after,
        predecessorSegmentHash: sha(segments.at(-1)!),
        events: [
          {
            sequence,
            source: target && variation !== "typing" ? "unattributed" : "editor",
            steps,
            beforeDocumentHash: before,
            afterDocumentHash: after,
          },
        ],
      }),
    );
    before = after;
  }
  const proposed = segments.pop()!;
  const accepted = segments.map((payload, i) => ({
    ...scope,
    revision: i + 1,
    senderId: scope.ownerId,
    payload,
    segmentHash: sha(payload),
  }));
  const state = {
    ...scope,
    role: "student" as const,
    actorId: scope.ownerId,
    editable: true,
    submitted: false,
    individual: true,
    clientReportedMissingSteps: false,
    revision: 4,
    segmentHash: accepted[3]!.segmentHash,
    contentHash: (JSON.parse(proposed) as EvidenceSegmentV2).initialDocumentHash,
    accepted,
  };
  const claim = {
    ...scope,
    baseRevision: 4,
    baseHash: state.segmentHash,
    baseContentHash: state.contentHash,
    sourceRevision: 2,
    sourceId: old,
    deletionHash: accepted[2]!.segmentHash,
    deletionSequence: 3,
    deletionStep: 0,
    targetHash: sha(proposed),
    targetSequence: variation === "gap" ? 6 : 5,
    firstStep: 0,
    lastStep: 1,
    newId: fresh,
    afterId: doc.firstChild!.attrs.nodeId as string,
  };
  return { state, claim, proposed };
}
let example: Awaited<ReturnType<typeof record>>;
beforeAll(async () => {
  example = await record();
});
it("recognises just the deleted paragraph with its marks, preserving the later edit", async () => {
  const { state, claim, proposed } = example;
  expect(await matchesParagraphReturn(state, claim, proposed, replay)).toBe(true);
});
it.each(["other text", "lost marks", "other edit", "gap", "typing"])(
  "refuses a correctly hashed different record: %s",
  async (variation) => {
    const { state, claim, proposed } = await record(variation);
    expect(await matchesParagraphReturn(state, claim, proposed, replay)).toBe(false);
  },
);
it.each([
  { role: "teacher" as const },
  { actorId: "other" },
  { ownerId: "other" },
  { submitted: true },
  { editable: false },
  { individual: false },
  { clientReportedMissingSteps: true },
  { revision: 5 },
  { contentHash: sha("other") },
  { segmentHash: sha("other") },
])("rejects a changed or ineligible work %j", async (change) => {
  const { state, claim, proposed } = example;
  expect(await matchesParagraphReturn({ ...state, ...change }, claim, proposed, replay)).toBe(
    false,
  );
});
it.each([
  { institutionId: "other" },
  { packageId: "other" },
  { documentId: "other" },
  { ownerId: "other" },
  { baseRevision: 3 },
  { baseHash: sha("other") },
  { baseContentHash: sha("other") },
  { sourceId: fresh },
  { sourceRevision: 1 },
  { deletionHash: sha("other") },
  { deletionSequence: 4 },
  { deletionStep: 1 },
  { targetHash: sha("other") },
  { targetSequence: 4 },
  { firstStep: 1 },
  { lastStep: 0 },
  { lastStep: 2 },
  { newId: old },
  { afterId: old },
])("rejects an incorrect binding %j", async (change) => {
  const { state, claim, proposed } = example;
  expect(await matchesParagraphReturn(state, { ...claim, ...change }, proposed, replay)).toBe(
    false,
  );
});
it.each([
  { ownerId: "other" },
  { senderId: "other" },
  { documentId: "other" },
  { institutionId: "other" },
  { packageId: "other" },
  { payload: "{}" },
  { revision: 6 },
  { segmentHash: sha("other") },
])("refuses a substituted revision %j", async (change) => {
  const { state, claim, proposed } = example;
  for (const i of [0, 1, 2, 3]) {
    const accepted = state.accepted.map((row, j) => (i === j ? { ...row, ...change } : row));
    expect(await matchesParagraphReturn({ ...state, accepted }, claim, proposed, replay)).toBe(
      false,
    );
  }
});
