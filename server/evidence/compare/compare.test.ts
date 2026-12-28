// SRV-9E: the comparison of two versions over a real record replayed by the
// server's v1 step replayer. Synthetic only: invented ids and filler text.
import { createHash } from "node:crypto";

import type { Node as PmNode } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";
import { describe, expect, it, vi } from "vitest";

import type { ReplaySourceResult } from "../../database/index.ts";
import {
  canonicalEvidenceSegmentV2,
  canonicalizeJcs,
  EDIT_STEP_FORMAT_V1,
  EDIT_STEP_FORMAT_V4,
  EVIDENCE_CANONICALIZATION_V2,
  EVIDENCE_HASH_ALGORITHM_V2,
  EVIDENCE_SEGMENT_SCHEMA_V2,
  type EvidenceStepV2,
  type JcsJsonValue,
  REVISION_ZERO_JCS,
  REVISION_ZERO_V4_JCS,
} from "../../domain/index.ts";
import {
  createEditStepsV1OnV2Replayer,
  createEditStepsV1Replayer,
  createEditStepsV3Replayer,
  createEditStepsV4Replayer,
  editStepJsonV4,
  InMemoryEvidencePayloadStore,
} from "../../external/storage/index.ts";
import { buildV2Work } from "../../../test-support/v2-work/index.ts";
import { reversedReads } from "../../../test-support/reversed-reads/index.ts";

import {
  compareStructuredWorkVersions,
  compareWorkVersions,
  MAX_COMPARE_SEGMENTS,
} from "./compare.ts";

const INSTITUTION = "11111111-1111-4111-8111-111111111111";
const PACKAGE = "pkg-test-z1";
const DOCUMENT = "doc-test-z1";
const BLOCK_B = "aaaaaaaa-0000-4000-8000-000000000002";
const replayer = createEditStepsV1Replayer();
const replayers = { v1: replayer };
const zero = replayer.load(JSON.parse(REVISION_ZERO_JCS) as JcsJsonValue);
const schema = zero.type.schema;
const sha = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const hashOf = (document: PmNode) => sha(canonicalizeJcs(replayer.toCanonical(document)));
// Another start than revision 0: a record from it, or a segment after it, is a break.
const elsewhere = replayer.load({
  schemaVersion: 1,
  nodes: [
    {
      type: "paragraph",
      id: "aaaaaaaa-0000-4000-8000-000000000001",
      children: [{ type: "text", text: "Drugi tekst.", marks: [] }],
    },
  ],
} as JcsJsonValue);

type Edit = (tr: Transform) => void;
type Plan = { edit: Edit; from?: PmNode };
type Capture = {
  format: typeof EDIT_STEP_FORMAT_V1 | typeof EDIT_STEP_FORMAT_V4;
  hash: (document: PmNode) => string;
  stepJson?: (value: unknown) => unknown;
};

/**
 * One segment of one event per plan, as capture writes it: the steps in
 * ProseMirror's JSON, a removing replace with its removedSha256 (the JCS of
 * the removed slice), chained by hash and sequence.
 */
function buildRecord(
  start: PmNode,
  plans: Plan[],
  capture: Capture = { format: EDIT_STEP_FORMAT_V1, hash: hashOf },
) {
  const segments: string[] = [];
  const hashes: string[] = [];
  let document = start;
  for (const [index, plan] of plans.entries()) {
    document = plan.from ?? document;
    const before = capture.hash(document);
    const tr = new Transform(document);
    plan.edit(tr);
    const steps = tr.steps.map((step, i) => {
      const json: unknown = step.toJSON();
      const value = (capture.stepJson ? capture.stepJson(json) : json) as Record<string, unknown>;
      const [from, to] = [value.from as number, value.to as number];
      if (value.stepType === "replace" && to > from && !value.structure) {
        value.removedSha256 = sha(canonicalizeJcs(tr.docs[i]!.slice(from, to).toJSON()));
      }
      return value as EvidenceStepV2;
    });
    document = tr.doc;
    const after = capture.hash(document);
    const sequence = index + 1;
    const payload = canonicalEvidenceSegmentV2({
      evidenceSchema: EVIDENCE_SEGMENT_SCHEMA_V2,
      canonicalization: EVIDENCE_CANONICALIZATION_V2,
      hashAlgorithm: EVIDENCE_HASH_ALGORITHM_V2,
      documentId: DOCUMENT,
      sessionId: "session-test",
      segmentId: `segment-${sequence}`,
      sequenceFrom: sequence,
      sequenceTo: sequence,
      observedStartedAt: "2026-10-20T10:00:00.000Z",
      observedEndedAt: "2026-10-20T10:00:00.000Z",
      initialDocumentHash: before,
      finalDocumentHash: after,
      predecessorSegmentHash: hashes.at(-1) ?? null,
      events: [
        {
          sequence,
          source: "editor",
          steps,
          beforeDocumentHash: before,
          afterDocumentHash: after,
        },
      ],
      captureContext: { editorModel: "prosemirror", transactionFormat: capture.format },
      evidenceProfileId: "standard-v1",
    });
    segments.push(payload);
    hashes.push(sha(payload));
  }
  return { segments, hashes };
}

/** Revision 1 types a paragraph, 2 adds a second one, 3 removes a word of the first. */
function threeRevisions() {
  return buildRecord(zero, [
    { edit: (tr) => tr.insert(1, schema.text("Prvi odlomak lorem.")) },
    {
      edit: (tr) => {
        // A split makes the new block without an id; an attr step gives it one.
        const end = tr.doc.content.size - 1;
        tr.split(end, 1, [{ type: schema.nodes.paragraph!, attrs: { nodeId: null } }]);
        tr.setNodeAttribute(end + 1, "nodeId", BLOCK_B);
        tr.insert(end + 2, schema.text("Drugi odlomak ipsum."));
      },
    },
    { edit: (tr) => tr.delete(1, 6) },
  ]);
}

type Built = { segments: string[]; hashes: string[] };

async function depsOf(record: Built, answer?: ReplaySourceResult) {
  const store = new InMemoryEvidencePayloadStore();
  for (const [index, canonicalPayload] of record.segments.entries()) {
    await store.putImmutable({
      institutionId: INSTITUTION,
      evidencePackageId: PACKAGE,
      segmentHash: record.hashes[index]!,
      canonicalPayload,
    });
  }
  const source = {
    readSource: vi.fn(
      async (): Promise<ReplaySourceResult> =>
        answer ?? {
          status: "found",
          documentId: DOCUMENT,
          withheld: false,
          institutionId: INSTITUTION,
          evidencePackageId: PACKAGE,
          head: { segmentHash: record.hashes.at(-1)!, segmentCount: record.hashes.length },
          segmentHashes: [...record.hashes],
        },
    ),
  };
  const readImmutable = vi.fn(store.readImmutable.bind(store));
  return { source, payloads: { readImmutable }, replayers };
}

describe("compareWorkVersions", () => {
  it("answers the same when reads end in reverse order", async () => {
    const deps = await depsOf(threeRevisions());
    const reads = reversedReads(deps.payloads.readImmutable, ({ segmentHash }) => segmentHash);
    const reversed = { ...deps, payloads: { readImmutable: reads.read } };
    const result = await compareWorkVersions(reversed, DOCUMENT, 1, 3);
    expect(result.status).toBe("ok");
    expect(result).toStrictEqual(await compareWorkVersions(deps, DOCUMENT, 1, 3));
    expect(reads.seen.peak).toBeGreaterThan(1);
  });

  it("stops at the earliest segment that cannot be read, with its reason", async () => {
    const record = threeRevisions();
    const deps = await depsOf(record);
    const answers = new Map<string, Awaited<ReturnType<typeof deps.payloads.readImmutable>>>([
      [record.hashes[1]!, { status: "not_found" }],
      [record.hashes[2]!, { status: "unavailable", reason: "timeout" }],
    ]);
    const reads = reversedReads(
      async (locator: Parameters<typeof deps.payloads.readImmutable>[0]) =>
        answers.get(locator.segmentHash) ?? deps.payloads.readImmutable(locator),
      ({ segmentHash }) => segmentHash,
    );
    expect(
      await compareWorkVersions(
        { ...deps, payloads: { readImmutable: reads.read } },
        DOCUMENT,
        1,
        3,
      ),
    ).toStrictEqual({ status: "unavailable", reason: "payload_missing" });
  });

  it("answers the difference by blocks between any two revisions of the record", async () => {
    const deps = await depsOf(threeRevisions());
    expect(await compareWorkVersions(deps, DOCUMENT, 1, 3)).toStrictEqual({
      status: "ok",
      from: 1,
      to: 3,
      blocks: [
        { change: "removed", kind: "paragraph", text: "Prvi odlomak lorem." },
        { change: "added", kind: "paragraph", text: "odlomak lorem." },
        { change: "added", kind: "paragraph", text: "Drugi odlomak ipsum." },
      ],
      moves: [
        {
          nodeId: "00000000-0000-4000-8000-000000000000",
          state: "changed",
          from: { position: 0, heading: null },
          to: { position: 0, heading: null },
        },
      ],
    });
    expect(await compareWorkVersions(deps, DOCUMENT, 2, 3)).toStrictEqual({
      status: "ok",
      from: 2,
      to: 3,
      blocks: [
        { change: "removed", kind: "paragraph", text: "Prvi odlomak lorem." },
        { change: "added", kind: "paragraph", text: "odlomak lorem." },
        { change: "unchanged", kind: "paragraph", text: "Drugi odlomak ipsum." },
      ],
      moves: [
        {
          nodeId: "00000000-0000-4000-8000-000000000000",
          state: "changed",
          from: { position: 0, heading: null },
          to: { position: 0, heading: null },
        },
      ],
    });
  });

  it("reads no segment after the later revision", async () => {
    const deps = await depsOf(threeRevisions());
    const result = await compareWorkVersions(deps, DOCUMENT, 1, 2);
    expect(result).toMatchObject({ status: "ok", from: 1, to: 2 });
    expect(deps.payloads.readImmutable).toHaveBeenCalledTimes(2);
  });

  it.each([
    [0, 1],
    [2, 2],
    [3, 1],
    [1.5, 3],
    [1, Number.MAX_SAFE_INTEGER + 1],
  ])("refuses from %s to %s as invalid input before any read", async (from, to) => {
    const deps = await depsOf(threeRevisions());
    expect(await compareWorkVersions(deps, DOCUMENT, from, to)).toStrictEqual({
      status: "invalid_input",
    });
    expect(deps.source.readSource).not.toHaveBeenCalled();
  });

  it("answers a document id that cannot exist as not found, before the source", async () => {
    const deps = await depsOf(threeRevisions());
    expect(await compareWorkVersions(deps, " doc", 1, 2)).toStrictEqual({ status: "not_found" });
    expect(deps.source.readSource).not.toHaveBeenCalled();
  });

  it("answers a revision beyond the record (the submission cut) as not found", async () => {
    const deps = await depsOf(threeRevisions());
    expect(await compareWorkVersions(deps, DOCUMENT, 1, 4)).toStrictEqual({
      status: "not_found",
    });
    expect(deps.payloads.readImmutable).not.toHaveBeenCalled();
  });

  it.each(["not_found", "unauthenticated"] as const)(
    "passes the source's %s through and reads nothing",
    async (status) => {
      const deps = await depsOf(threeRevisions(), { status });
      expect(await compareWorkVersions(deps, DOCUMENT, 1, 2)).toStrictEqual({ status });
      expect(deps.payloads.readImmutable).not.toHaveBeenCalled();
    },
  );

  it("answers a source that throws or is unavailable as unavailable", async () => {
    const deps = await depsOf(threeRevisions());
    deps.source.readSource.mockRejectedValueOnce(new Error("down"));
    expect(await compareWorkVersions(deps, DOCUMENT, 1, 2)).toStrictEqual({
      status: "unavailable",
      reason: "source_unavailable",
    });
    const other = await depsOf(threeRevisions(), { status: "unavailable", reason: "x" });
    expect(await compareWorkVersions(other, DOCUMENT, 1, 2)).toStrictEqual({
      status: "unavailable",
      reason: "source_unavailable",
    });
  });

  it("refuses a later revision above the segment limit as too large before any read", async () => {
    const hashes = Array.from({ length: MAX_COMPARE_SEGMENTS + 1 }, (_, i) =>
      i.toString(16).padStart(64, "0"),
    );
    const deps = await depsOf({ segments: [], hashes });
    expect(await compareWorkVersions(deps, DOCUMENT, 1, MAX_COMPARE_SEGMENTS + 1)).toStrictEqual({
      status: "too_large",
    });
    expect(deps.payloads.readImmutable).not.toHaveBeenCalled();
  });

  it("answers a missing or a changed stored segment as unavailable", async () => {
    const record = threeRevisions();
    const missing = await depsOf({ segments: record.segments.slice(0, 1), hashes: record.hashes });
    expect(await compareWorkVersions(missing, DOCUMENT, 1, 2)).toStrictEqual({
      status: "unavailable",
      reason: "payload_missing",
    });
    const listed = [...record.hashes];
    listed[0] = sha("another segment");
    const changed = await depsOf(record, {
      status: "found",
      documentId: DOCUMENT,
      withheld: false,
      institutionId: INSTITUTION,
      evidencePackageId: PACKAGE,
      head: { segmentHash: listed.at(-1)!, segmentCount: 3 },
      segmentHashes: listed,
    });
    expect(await compareWorkVersions(changed, DOCUMENT, 1, 2)).toStrictEqual({
      status: "unavailable",
      reason: "payload_missing",
    });
  });

  it("answers a segment of another document or bytes that are no segment as unavailable", async () => {
    const record = threeRevisions();
    const other = await depsOf(record, {
      status: "found",
      documentId: "doc-test-other",
      withheld: false,
      institutionId: INSTITUTION,
      evidencePackageId: PACKAGE,
      head: { segmentHash: record.hashes.at(-1)!, segmentCount: 3 },
      segmentHashes: [...record.hashes],
    });
    expect(await compareWorkVersions(other, "doc-test-other", 1, 2)).toStrictEqual({
      status: "unavailable",
      reason: "segment_mismatch",
    });
    const deps = await depsOf(record);
    deps.payloads.readImmutable.mockResolvedValueOnce({
      status: "found",
      bytes: new TextEncoder().encode("{}"),
    });
    expect(await compareWorkVersions(deps, DOCUMENT, 1, 2)).toStrictEqual({
      status: "unavailable",
      reason: "invalid_segment",
    });
  });

  // The request may hold the label of a work; the segments name the work itself.
  it("compares the versions of a work asked for by its label", async () => {
    const deps = await depsOf(threeRevisions());
    const byId = await compareWorkVersions(deps, DOCUMENT, 1, 3);
    const byLabel = await compareWorkVersions(deps, "wl1-label-of-the-work", 1, 3);
    expect(byLabel.status).toBe("ok");
    expect(byLabel).toStrictEqual(byId);
    expect(JSON.stringify(byLabel)).not.toContain(DOCUMENT);
  });

  // B-12: the removed range of revision 3 does not hash to its removedSha256.
  // The segment is well formed and listed under its own hash, so only the
  // server's replay can refuse it, and no text is answered.
  it("never answers a text whose removed range does not match its removedSha256", async () => {
    const record = threeRevisions();
    const last = JSON.parse(record.segments[2]!) as {
      events: { steps: { removedSha256?: string }[] }[];
    };
    const step = last.events[0]!.steps.find((s) => s.removedSha256 !== undefined)!;
    step.removedSha256 = "0".repeat(64);
    const tampered = canonicalizeJcs(last as unknown as JcsJsonValue);
    const segments = [...record.segments.slice(0, 2), tampered];
    const hashes = [...record.hashes.slice(0, 2), sha(tampered)];
    const deps = await depsOf({ segments, hashes });
    expect(await compareWorkVersions(deps, DOCUMENT, 1, 3)).toStrictEqual({
      status: "unavailable",
      reason: "replay_failed",
    });
    expect(await compareWorkVersions(deps, DOCUMENT, 1, 2)).toMatchObject({
      status: "ok",
    });
  });

  it("answers a record with a break before the later revision as unavailable", async () => {
    const record = buildRecord(zero, [
      { edit: (tr) => tr.insert(1, schema.text("Odlomak A.")) },
      { from: elsewhere, edit: (tr) => tr.insert(1, schema.text("x")) },
    ]);
    const deps = await depsOf(record);
    expect(await compareWorkVersions(deps, DOCUMENT, 1, 2)).toStrictEqual({
      status: "unavailable",
      reason: "record_break",
    });
  });

  it("answers a record that does not start at revision 0 as unavailable", async () => {
    const record = buildRecord(elsewhere, [
      { edit: (tr) => tr.insert(1, schema.text("x")) },
      { edit: (tr) => tr.insert(1, schema.text("y")) },
    ]);
    const deps = await depsOf(record);
    expect(await compareWorkVersions(deps, DOCUMENT, 1, 2)).toStrictEqual({
      status: "unavailable",
      reason: "record_break",
    });
  });

  it("answers a record in a format with no replayer given as unavailable", async () => {
    const deps = await depsOf(threeRevisions());
    const v3Only = { ...deps, replayers: { v1: { ...replayer, transactionFormat: "other" } } };
    expect(await compareWorkVersions(v3Only, DOCUMENT, 1, 2)).toStrictEqual({
      status: "unavailable",
      reason: "unsupported_format",
    });
  });
});

// SRV-33B-POTROSACI: a work of document v2 records ductus-edit-steps-v1 (v4 §9
// t. 9). The comparison takes the version from the revision 0 the record
// starts at and reads the recorded v1 steps over document v2, as the routes
// wire it (work-compare, comments).
describe("compareWorkVersions of a work of document v2", () => {
  const routeReplayers = {
    v1: replayer,
    v2: createEditStepsV1OnV2Replayer(),
    v3: createEditStepsV3Replayer(),
  };
  const v2Deps = async (formats?: string[]) => {
    const work = await buildV2Work({ documentId: DOCUMENT, ...(formats ? { formats } : {}) });
    return { ...(await depsOf(work)), replayers: routeReplayers };
  };

  it("answers the difference between two revisions replayed from v2 revision 0", async () => {
    const deps = await v2Deps();
    expect(await compareWorkVersions(deps, DOCUMENT, 1, 3)).toStrictEqual({
      status: "ok",
      from: 1,
      to: 3,
      blocks: [
        { change: "removed", kind: "paragraph", text: "Prvi izmisljeni " },
        { change: "added", kind: "paragraph", text: "Prvi izmisljeni odlomak lorem." },
      ],
      moves: [
        {
          nodeId: "00000000-0000-4000-8000-000000000000",
          state: "changed",
          from: { position: 0, heading: null },
          to: { position: 0, heading: null },
        },
      ],
    });
  });

  it("still answers a v1 work over v1 revision 0 when every replayer is given", async () => {
    const deps = { ...(await depsOf(threeRevisions())), replayers: routeReplayers };
    expect(await compareWorkVersions(deps, DOCUMENT, 2, 3)).toMatchObject({ status: "ok" });
  });

  it("never reads a v2 work with the v1 replayer: without the v2 one it is unsupported", async () => {
    // Before SRV-33B-POTROSACI the v1 replayer took it from v1 revision 0: a break (503).
    const deps = { ...(await v2Deps()), replayers: { v1: replayer } };
    expect(await compareWorkVersions(deps, DOCUMENT, 1, 2)).toStrictEqual({
      status: "unavailable",
      reason: "unsupported_format",
    });
  });

  it("refuses a later segment of a v2 work recorded in another format", async () => {
    const deps = await v2Deps([EDIT_STEP_FORMAT_V1, "ductus-edit-steps-v3"]);
    expect(await compareWorkVersions(deps, DOCUMENT, 1, 2)).toStrictEqual({
      status: "unavailable",
      reason: "unsupported_format",
    });
  });

  it("never takes v3 steps from v2 revision 0: the v3 start check breaks", async () => {
    const deps = await v2Deps(["ductus-edit-steps-v3", "ductus-edit-steps-v3"]);
    expect(await compareWorkVersions(deps, DOCUMENT, 1, 2)).toStrictEqual({
      status: "unavailable",
      reason: "record_break",
    });
  });

  it("refuses a v2 replayer that reads another format", async () => {
    const deps = await v2Deps();
    const other = { ...deps, replayers: { ...routeReplayers, v2: createEditStepsV3Replayer() } };
    expect(await compareWorkVersions(other, DOCUMENT, 1, 2)).toStrictEqual({
      status: "unavailable",
      reason: "unsupported_format",
    });
  });
});

describe("compareStructuredWorkVersions", () => {
  const blockId = "aaaaaaaa-0000-4000-8000-000000000003";
  const headingId = "aaaaaaaa-0000-4000-8000-000000000004";
  const tailId = "aaaaaaaa-0000-4000-8000-000000000005";
  const v4 = createEditStepsV4Replayer();
  const start = v4.load(JSON.parse(REVISION_ZERO_V4_JCS) as JcsJsonValue);
  const v4Schema = start.doc.type.schema;
  const rows = [
    ["A", "B"],
    ["C", "D"],
  ];
  const editedRows = [
    ["A", "B"],
    ["C", "Izmjena"],
  ];
  const code = "return 1\n";
  const codeEdit = "return 2";

  function append(tr: Transform, block: PmNode, id: string) {
    const pos = tr.doc.content.size;
    tr.insert(pos, block);
    tr.setNodeAttribute(pos, "nodeId", id);
  }

  function recordOf(kind: "table" | "codeBlock", action: "edit" | "move") {
    const write = (value: string): Plan => ({
      edit: (tr) => tr.insert(tr.doc.firstChild!.nodeSize - 1, v4Schema.text(value)),
    });
    return buildRecord(
      start.doc,
      [
        write("Prva predaja."),
        {
          edit: (tr) => {
            const block =
              kind === "table"
                ? v4Schema.nodes.table!.create({
                    nodeId: null,
                    rows,
                    header: true,
                    landscape: false,
                    stripes: false,
                  })
                : v4Schema.nodes.codeBlock!.create(
                    { nodeId: null, language: "python" },
                    v4Schema.text(code),
                  );
            append(tr, block, blockId);
            append(
              tr,
              v4Schema.nodes.heading!.create({ nodeId: null, level: 1 }, v4Schema.text("Metoda")),
              headingId,
            );
            append(
              tr,
              v4Schema.nodes.paragraph!.create({ nodeId: null }, v4Schema.text("Opis.")),
              tailId,
            );
          },
        },
        write(" Predano."),
        write(" Dodatak."),
        {
          edit: (tr) => {
            const offset = tr.doc.firstChild!.nodeSize;
            const block = tr.doc.child(1);
            if (action === "move") {
              tr.delete(offset, offset + block.nodeSize);
              append(
                tr,
                block.type.create({ ...block.attrs, nodeId: null }, block.content),
                blockId,
              );
            } else if (kind === "table") {
              tr.setNodeMarkup(offset, null, { ...block.attrs, rows: editedRows });
            } else {
              tr.insert(offset + block.nodeSize - 1, v4Schema.text(codeEdit));
            }
          },
        },
        ...Array.from({ length: 4 }, () => write(" SAMO_NACRT")),
      ],
      {
        format: EDIT_STEP_FORMAT_V4,
        hash: (doc) => sha(canonicalizeJcs(v4.toCanonical({ ...start, doc }))),
        stepJson: editStepJsonV4,
      },
    );
  }

  it.each([
    ["table", "edit"],
    ["table", "move"],
    ["codeBlock", "edit"],
    ["codeBlock", "move"],
  ] as const)(
    "replays submitted %s %s by ID without reading the live draft",
    async (kind, action) => {
      const record = recordOf(kind, action);
      const legacy = await depsOf(record);
      const deps = { ...legacy, replayers: { ...legacy.replayers, v4 } };
      const result = await compareStructuredWorkVersions(deps, DOCUMENT, 2, 5);
      expect(result).toMatchObject({
        status: "ok",
        from: 2,
        to: 5,
        moves: expect.arrayContaining([
          {
            nodeId: blockId,
            state: action === "edit" ? "changed" : "moved",
            from: { position: 1, heading: null },
            to:
              action === "edit"
                ? { position: 1, heading: null }
                : { position: 3, heading: "Metoda" },
          },
        ]),
      });
      expect(JSON.stringify(result)).not.toContain("SAMO_NACRT");
      expect(deps.payloads.readImmutable.mock.calls.map(([key]) => key.segmentHash)).toEqual(
        record.hashes.slice(0, 5),
      );

      if (result.status !== "ok") throw new Error("expected reconstructed blocks");
      const shape = kind === "table" ? { rows, header: true } : { text: code, language: "python" };
      const after =
        action === "move"
          ? shape
          : kind === "table"
            ? { rows: editedRows, header: true }
            : { text: code + codeEdit, language: "python" };
      expect(result.blocks).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind,
            ...shape,
            change: "removed",
            blockId,
          }),
          expect.objectContaining({
            kind,
            ...after,
            change: "added",
            blockId,
          }),
        ]),
      );

      // The older answer has four kinds of block only: there the same block is a paragraph of text.
      const plain = await compareWorkVersions(deps, DOCUMENT, 2, 5);
      if (plain.status !== "ok") throw new Error("expected text blocks");
      const textOf = (block: { rows?: string[][]; text?: string }) =>
        block.rows?.map((row) => row.join("\t")).join("\n") ?? block.text;
      expect(plain.blocks).toEqual(
        expect.arrayContaining([
          { kind: "paragraph", text: textOf(shape), change: "removed" },
          { kind: "paragraph", text: textOf(after), change: "added" },
        ]),
      );
      expect(plain.moves).toEqual(result.moves);

      // Between revisions 4 and 5 nothing else changes, and that is still a difference.
      const alone = await compareWorkVersions(deps, DOCUMENT, 4, 5);
      if (alone.status !== "ok") throw new Error("expected text blocks");
      expect(alone.blocks.filter(({ change }) => change !== "unchanged")).toEqual([
        { kind: "paragraph", text: textOf(shape), change: "removed" },
        { kind: "paragraph", text: textOf(after), change: "added" },
      ]);
    },
  );
});
