// KR-V4-SRV: an invented record of a work of document v4, as capture writes
// it for a work student.work.open opens since the switch to v4
// (20261221230000_open_work_v4.sql): it starts at revision 0 of document v4
// and records its steps in ductus-edit-steps-v4 (v4 §9 and §11). The steps
// are applied by the server's own v4 replayer, so every hash is the real one.
// Every id and text below is made up.
import { createHash } from "node:crypto";

import { Transform } from "@tiptap/pm/transform";

import {
  canonicalEvidenceSegmentV2,
  canonicalizeJcs,
  EDIT_STEP_FORMAT_V4,
  EVIDENCE_CANONICALIZATION_V2,
  EVIDENCE_HASH_ALGORITHM_V2,
  EVIDENCE_SEGMENT_SCHEMA_V2,
  type EvidenceStepV2,
  type JcsJsonValue,
  REVISION_ZERO_V4_JCS,
  sha256WebCrypto,
} from "../../server/domain/index.ts";
import { createEditStepsV4Replayer, editStepJsonV4 } from "../../server/external/storage/index.ts";

export const V4_WORK_DOCUMENT = "dokument-izmisljeni-v4";

/** Texts typed one per segment at the end of the one paragraph of revision 0. */
export const V4_WORK_TEXTS = ["Izmisljeni ", "odlomak ", "v4."] as const;

export type V4Work = {
  /** The exact canonical text of each segment, in chain order. */
  segments: string[];
  hashes: string[];
  /** The canonical document at each revision: 0 is revision 0 of document v4. */
  documents: string[];
  head: { segmentHash: string; segmentCount: number };
};

/**
 * One segment of one event per text. `formats[i]` is the format segment i
 * names (`ductus-edit-steps-v4` unless a test asks for another to see it
 * refused); the steps are the same v4 steps either way.
 */
export async function buildV4Work(
  options: {
    texts?: readonly string[];
    formats?: readonly string[];
    /** The source of segment i's event (`editor` unless given). */
    sources?: readonly ("editor" | "unattributed")[];
    /** The instant segment i was observed at (one instant for all unless given). */
    observedAt?: readonly string[];
  } = {},
): Promise<V4Work> {
  const replayer = createEditStepsV4Replayer();
  const texts = options.texts ?? V4_WORK_TEXTS;
  let document = replayer.load(JSON.parse(REVISION_ZERO_V4_JCS) as JcsJsonValue);
  if (canonicalizeJcs(replayer.toCanonical(document)) !== REVISION_ZERO_V4_JCS) {
    throw new Error("not revision 0 of document v4");
  }
  let typed = 0;
  const documents = [REVISION_ZERO_V4_JCS];
  const segments: string[] = [];
  const hashes: string[] = [];
  for (const [index, text] of texts.entries()) {
    const sequence = 1 + index;
    const before = await sha256WebCrypto(documents.at(-1)!);
    // Position 1 is the start of the paragraph's text.
    const at = 1 + typed;
    const steps = [
      { stepType: "replace", from: at, to: at, slice: { content: [{ type: "text", text }] } },
    ];
    const event = { sequence, source: options.sources?.[index] ?? ("editor" as const), steps };
    const observedAt = options.observedAt?.[index] ?? "2026-11-30T10:00:00.000Z";
    document = replayer.apply(document, {
      ...event,
      beforeDocumentHash: before,
      afterDocumentHash: "",
    } as never);
    typed += [...text].length;
    const canonical = canonicalizeJcs(replayer.toCanonical(document));
    const after = await sha256WebCrypto(canonical);
    documents.push(canonical);
    const payload = canonicalEvidenceSegmentV2({
      evidenceSchema: EVIDENCE_SEGMENT_SCHEMA_V2,
      canonicalization: EVIDENCE_CANONICALIZATION_V2,
      hashAlgorithm: EVIDENCE_HASH_ALGORITHM_V2,
      documentId: V4_WORK_DOCUMENT,
      sessionId: "sesija-izmisljena-v4",
      segmentId: `odsjecak-izmisljeni-v4-${sequence}`,
      sequenceFrom: sequence,
      sequenceTo: sequence,
      observedStartedAt: observedAt,
      observedEndedAt: observedAt,
      initialDocumentHash: before,
      finalDocumentHash: after,
      predecessorSegmentHash: hashes.at(-1) ?? null,
      events: [{ ...event, beforeDocumentHash: before, afterDocumentHash: after }],
      captureContext: {
        editorModel: "prosemirror",
        transactionFormat: (options.formats?.[index] ?? EDIT_STEP_FORMAT_V4) as never,
      },
      evidenceProfileId: "standard-v1",
    });
    segments.push(payload);
    hashes.push(await sha256WebCrypto(payload));
  }
  return {
    segments,
    hashes,
    documents,
    head: { segmentHash: hashes.at(-1)!, segmentCount: hashes.length },
  };
}

const TABLE = "aaaaaaaa-0000-4000-8000-000000000001";
const CODE = "aaaaaaaa-0000-4000-8000-000000000002";
const ORIGINAL_CODE = "def rezultat():\n    return 12";
const CODE_EDIT = "\n    # Izmjena";
const ROWS = [
  ["Grad", "Broj"],
  ["Izmišljeni grad", "12"],
];
const EDITED_ROWS = [
  ["Grad", "Broj"],
  ["Izmišljeni grad", "13"],
];

export const V4_REVIEW = {
  tableId: TABLE,
  codeId: CODE,
  originalCode: ORIGINAL_CODE,
  codeEdit: CODE_EDIT,
  rows: ROWS,
  editedRows: EDITED_ROWS,
};

export function buildV4ReviewWork(documentId: string) {
  const replayer = createEditStepsV4Replayer();
  const start = replayer.load(JSON.parse(REVISION_ZERO_V4_JCS) as JcsJsonValue);
  const schema = start.doc.type.schema;
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");
  const segments: string[] = [];
  const hashes: string[] = [];
  let doc = start.doc;
  let before = sha(REVISION_ZERO_V4_JCS);
  for (let sequence = 1; sequence <= 9; sequence += 1) {
    const tr = new Transform(doc);
    if (sequence === 2) {
      const tableAt = tr.doc.content.size;
      tr.insert(
        tableAt,
        schema.nodes.table!.create({
          nodeId: null,
          rows: ROWS,
          header: true,
          stripes: false,
          landscape: false,
        }),
      );
      tr.setNodeAttribute(tableAt, "nodeId", TABLE);
      const codeAt = tr.doc.content.size;
      tr.insert(
        codeAt,
        schema.nodes.codeBlock!.create(
          { nodeId: null, language: "python", caption: "Izračun" },
          schema.text(ORIGINAL_CODE),
        ),
      );
      tr.setNodeAttribute(codeAt, "nodeId", CODE);
    } else if (sequence === 5) {
      const tableAt = tr.doc.firstChild!.nodeSize;
      const table = tr.doc.child(1);
      tr.setNodeMarkup(tableAt, null, { ...table.attrs, rows: EDITED_ROWS });
      tr.insert(tr.doc.content.size - 1, schema.text(CODE_EDIT));
    } else {
      tr.insert(
        tr.doc.firstChild!.nodeSize - 1,
        schema.text(sequence > 5 ? " SAMO_NACRT" : " Predano."),
      );
    }
    const steps = tr.steps.map((step, index) => {
      const json = editStepJsonV4(step.toJSON()) as Record<string, unknown>;
      const from = json.from as number;
      const to = json.to as number;
      if (json.stepType === "replace" && to > from && json.structure !== true) {
        json.removedSha256 = sha(canonicalizeJcs(tr.docs[index]!.slice(from, to).toJSON()));
      }
      return json as EvidenceStepV2;
    });
    doc = tr.doc;
    const after = sha(canonicalizeJcs(replayer.toCanonical({ ...start, doc })));
    const date = "2026-11-30T10:00:00.000Z";
    const payload = canonicalEvidenceSegmentV2({
      evidenceSchema: EVIDENCE_SEGMENT_SCHEMA_V2,
      canonicalization: EVIDENCE_CANONICALIZATION_V2,
      hashAlgorithm: EVIDENCE_HASH_ALGORITHM_V2,
      documentId,
      sessionId: "izmisljena-sesija",
      segmentId: "izmisljeni-segment-" + String(sequence),
      sequenceFrom: sequence,
      sequenceTo: sequence,
      observedStartedAt: date,
      observedEndedAt: date,
      initialDocumentHash: before,
      finalDocumentHash: after,
      predecessorSegmentHash: hashes.at(-1) ?? null,
      events: [
        { sequence, source: "editor", steps, beforeDocumentHash: before, afterDocumentHash: after },
      ],
      captureContext: { editorModel: "prosemirror", transactionFormat: EDIT_STEP_FORMAT_V4 },
      evidenceProfileId: "standard-v1",
    });
    segments.push(payload);
    hashes.push(sha(payload));
    before = after;
  }
  return { segments, hashes };
}
