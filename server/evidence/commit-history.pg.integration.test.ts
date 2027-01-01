// F4-PREGLED-SRV items F4S-08 and F4S-09 against the database: the history
// reads of a commit (createEvidenceCommitHistory) under the app role, over the
// rows real commits wrote. Every person, text and id is invented.
import { readFileSync } from "node:fs";

import { expect, it, vi } from "vitest";

import { createTestDatabase } from "../../test-support/database/index.ts";
import { DOMAIN, testSigner } from "../../test-support/pending-receipt/index.ts";
import {
  createEvidenceCommitHistory,
  createEvidenceCommitter,
  createRefusedTransitionRecorder,
  createWorkOpener,
  type WithActor,
} from "../database/index.ts";
import {
  canonicalizeJcs,
  EDIT_STEP_FORMAT_V4,
  EVIDENCE_CANONICALIZATION_V2,
  EVIDENCE_HASH_ALGORITHM_V2,
  EVIDENCE_SEGMENT_SCHEMA_V2,
  type JcsJsonValue,
  revisionZeroDocumentV4,
  sha256WebCrypto,
} from "../domain/index.ts";
import {
  createEditStepsV4Replayer,
  InMemoryEvidencePayloadStore,
} from "../external/storage/index.ts";
import { createEvidenceService } from "./index.ts";

const INSTITUTION_FIXTURE = new URL(
  "../../db/main/tests/fixtures/institution.inc",
  import.meta.url,
);
const KEY_ID = "kljuc-izmisljeni-f4s";
const STUDENT_TOKEN = "D".repeat(43);
const ASSIGNMENT = "00000000-0000-4000-8000-0000000000a1";
const ENCODER = new TextEncoder();
// KR-V4-SRV: a new text work is document v4 and records ductus-edit-steps-v4.
const replayer = createEditStepsV4Replayer();

type Edit = {
  documentId: string;
  evidenceProfileId: string;
  session: string;
  id: string;
  sequence: number;
  before: { canonical: JcsJsonValue; hash: string };
  predecessor: string | null;
  at: number;
  text: string;
  /** Text the steps claim to insert, when they lie about the document they end in. */
  claimed?: string;
};

/** One event inserting `text` at `at`; the hashes are those of the replayed document. */
async function editOf(edit: Edit) {
  const step = (text: string) => ({
    stepType: "replace",
    from: edit.at,
    to: edit.at,
    slice: { content: [{ type: "text", text }] },
  });
  const event = {
    sequence: edit.sequence,
    source: "editor",
    steps: [step(edit.text)],
    touchedNodeIds: [] as string[],
    beforeDocumentHash: edit.before.hash,
    afterDocumentHash: "",
  };
  const doc = replayer.load(edit.before.canonical);
  const nodes = (edit.before.canonical as { nodes: { id: string }[] }).nodes;
  event.touchedNodeIds = [nodes[0]!.id];
  const after = replayer.toCanonical(replayer.apply(doc, event as never));
  const snapshot = canonicalizeJcs(after);
  const hash = await sha256WebCrypto(snapshot);
  event.afterDocumentHash = hash;
  if (edit.claimed !== undefined) event.steps = [step(edit.claimed)];
  const segment = canonicalizeJcs({
    evidenceSchema: EVIDENCE_SEGMENT_SCHEMA_V2,
    canonicalization: EVIDENCE_CANONICALIZATION_V2,
    hashAlgorithm: EVIDENCE_HASH_ALGORITHM_V2,
    documentId: edit.documentId,
    sessionId: edit.session,
    segmentId: edit.id,
    sequenceFrom: edit.sequence,
    sequenceTo: edit.sequence,
    observedStartedAt: "2026-11-21T10:00:00.000Z",
    observedEndedAt: "2026-11-21T10:00:00.000Z",
    initialDocumentHash: edit.before.hash,
    finalDocumentHash: hash,
    predecessorSegmentHash: edit.predecessor,
    events: [event],
    captureContext: { editorModel: "prosemirror", transactionFormat: EDIT_STEP_FORMAT_V4 },
    evidenceProfileId: edit.evidenceProfileId,
  });
  return {
    segment: ENCODER.encode(segment),
    segmentHash: await sha256WebCrypto(segment),
    document: ENCODER.encode(snapshot),
    after: { canonical: after, hash },
  };
}

it("checks a commit's steps and its keep_local against the rows earlier commits wrote (F4S-08, F4S-09)", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(INSTITUTION_FIXTURE, "utf8"));
    const signer = testSigner(KEY_ID);
    await db.exec("SET LOCAL ROLE ductus_evidence");
    await db.query(
      "INSERT INTO evidence.domain (id, institution_id, region) VALUES ($1, pg_temp.id('fak_a'), 'eu-central-1')",
      [DOMAIN],
    );
    await db.query(
      `INSERT INTO evidence.signing_key (key_id, key_version, evidence_domain_id, institution_id,
         purpose, algorithm, key_base64url, valid_from)
       VALUES ($1, '1', $2, pg_temp.id('fak_a'), 'receipt', 'Ed25519', $3,
         date_trunc('minute', now()) - interval '1 day')`,
      [KEY_ID, DOMAIN, signer.key().keyBase64Url],
    );
    await db.exec("RESET ROLE");

    const withActor: WithActor = async (token, run) => {
      await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
      await db.exec("SET LOCAL ROLE ductus_app");
      try {
        return await run({
          async query<Row>(sql: string, values?: readonly unknown[]) {
            const { rows } = await db.query<Row>(sql, [...(values ?? [])]);
            return { rows, rowCount: rows.length };
          },
        });
      } finally {
        await db.exec("RESET ROLE");
      }
    };
    const opened = await createWorkOpener(withActor).openWork(STUDENT_TOKEN, ASSIGNMENT, true, 4);
    if (!opened.ok) throw new Error(opened.error.code);
    const { documentId, documentHash, evidenceProfileId } = opened.value;

    const history = createEvidenceCommitHistory(withActor);
    const payloads = new InMemoryEvidencePayloadStore();
    const put = vi.spyOn(payloads, "putImmutable");
    const service = createEvidenceService({
      committer: createEvidenceCommitter(withActor, signer.provider),
      payloads,
      history,
      textReplayerOf: (version) => (version === 4 ? replayer : null),
      recordRefusedTransition: createRefusedTransitionRecorder(withActor),
      onUnrecorded: (error) => {
        throw error;
      },
    });
    const base = { documentId, evidenceProfileId };
    const zero = {
      canonical: revisionZeroDocumentV4() as unknown as JcsJsonValue,
      hash: documentHash,
    };

    // Revision 1 from session A.
    const first = await editOf({
      ...base,
      session: "sesija-a",
      id: "odsjecak-1",
      sequence: 1,
      before: zero,
      predecessor: null,
      at: 1,
      text: "Izmišljeni prvi odlomak.",
    });
    expect(
      await service.commit(STUDENT_TOKEN, {
        documentId,
        clientTransactionId: "tx-f4s-1",
        baseRevision: 0,
        segment: first.segment,
        document: first.document,
      }),
    ).toMatchObject({ status: "committed", revision: 1 });

    // F4S-08: the kept document of revision 1 is read back under the student's RLS.
    expect(await history.documentAt(STUDENT_TOKEN, documentId, first.after.hash)).toBe(
      canonicalizeJcs(first.after.canonical),
    );
    expect(await history.documentAt("E".repeat(43), documentId, first.after.hash)).toBeNull();

    const next = (change: Partial<Edit>) =>
      editOf({
        ...base,
        session: "sesija-a",
        id: "odsjecak-2",
        sequence: 2,
        before: first.after,
        predecessor: first.segmentHash,
        at: 1,
        text: "Uvod. ",
        ...change,
      });
    const commit2 = (edit: Awaited<ReturnType<typeof editOf>>, change: object = {}) =>
      service.commit(STUDENT_TOKEN, {
        documentId,
        clientTransactionId: "tx-f4s-2",
        baseRevision: 1,
        segment: edit.segment,
        document: edit.document,
        ...change,
      });
    const keepLocal = { resolution: { kind: "keep_local" as const, conflictBaseRevision: 0 } };
    const puts = put.mock.calls.length;

    // F4S-08: steps that do not give the document they name are refused before storage.
    expect(await commit2(await next({ claimed: "Drugi uvod. " }))).toEqual({ status: "invalid" });
    // F4S-09: keep_local over revision 1, which session A itself wrote.
    expect(await commit2(await next({}), keepLocal)).toEqual({ status: "invalid" });
    expect(put.mock.calls.length).toBe(puts);
    expect(
      await history.otherSessionBetween(STUDENT_TOKEN, {
        documentId,
        fromRevision: 0,
        toRevision: 1,
        sessionId: "sesija-a",
      }),
    ).toBe(false);

    // R-194: every transition the record cannot make is refused before storage.
    // At the current revision it leaves one row of fault; a stale base leaves none.
    const refusedRows = async () =>
      (
        await db.query(
          "SELECT revision::int, kind FROM evidence.refused_transition WHERE document_id = $1 ORDER BY kind",
          [documentId],
        )
      ).rows;
    expect(await commit2(await next({}), { baseRevision: 0 })).toMatchObject({
      status: "stale_base",
    });
    expect(await refusedRows()).toEqual([]);
    const refused: [Partial<Edit>, string][] = [
      [{ predecessor: null }, "chain_conflict"],
      [{ sequence: 1 }, "invalid"],
      [{ sequence: 3 }, "not_continuous"],
      [{ before: zero }, "not_continuous"],
    ];
    for (const [change, status] of refused) {
      expect(await commit2(await next(change))).toMatchObject({ status });
    }
    expect(await refusedRows()).toEqual([
      { revision: 1, kind: "chain_conflict" },
      { revision: 1, kind: "not_continuous" },
      { revision: 1, kind: "sequence_back" },
    ]);
    expect(put.mock.calls.length).toBe(puts);

    // The same keep_local from session B stands on a revision of another session.
    expect(await commit2(await next({ session: "sesija-b" }), keepLocal)).toMatchObject({
      status: "committed",
      revision: 2,
    });
  } finally {
    await db.close();
  }
});
