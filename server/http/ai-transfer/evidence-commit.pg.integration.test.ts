// ED-D-AITRANSFER-SRV (Ductus#2064): POST /api/v1/evidence/commit/v4
// (evidence.commit-four.post) takes a v4 segment with an `ai-transfer` event,
// and POST /api/v1/evidence/commit still refuses every v4 segment, through the
// real routes, service and
// database (evidence-segment-v4: „Zapis … postoji za istog principala i isti
// dokument, i njegov hash je jednak veznom hashu”; „Jedan zapis … veže
// najviše jedan događaj”). The link is checked by app.commit_evidence_segment
// in the commit's transaction (20261220490000): another student's record, no
// record, another hash and a record already bound all read as the same 422
// `invalid` and write no revision; the same commit sent again is a duplicate.
// The record comes from assistant.create_ai_transfer, as the route of the
// editor makes it. Every person, text and id is invented.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import { DOMAIN, testSigner } from "../../../test-support/pending-receipt/index.ts";
import {
  createActorReader,
  createAiTransfers,
  createEvidenceCommitHistory,
  createEvidenceCommitter,
  createWorkOpener,
  type WithActor,
} from "../../database/index.ts";
import { createEvidenceService } from "../../evidence/index.ts";
import {
  createEditStepsV4Replayer,
  InMemoryEvidencePayloadStore,
} from "../../external/storage/index.ts";
import { createDatabases, createEvidenceCommitRoute, createLayers, startServer } from "../index.ts";

import { createAiTransferRoutesFor } from "./index.ts";

const INSTITUTION_FIXTURE = new URL(
  "../../../db/main/tests/fixtures/institution.inc",
  import.meta.url,
);
const KEY_ID = "kljuc-izmisljeni-ai-prijenos";
const ASSIGNMENT = "00000000-0000-4000-8000-0000000000a1";
const ORIGIN = "https://ductura.example.invalid";
const ENCODER = new TextEncoder();
const replayer = createEditStepsV4Replayer();

const ANA_ANSWER = "Izmišljeni odgovor: Lorem odlomak o gradskom vijeću. Kraj.";
const ANA_TEXT = "Lorem odlomak o gradskom vijeću.";
const ANA_SECOND = "Kraj.";
const DORA_ANSWER = "Dorin izmišljeni odgovor o knjižnici.";
const DORA_TEXT = "o knjižnici";

// Written out here: `http` does not import `domain` (docs/server-map.md §2).
// The v4 revision 0 as the contract writes it (document-schema-v4).
const REVISION_ZERO_V4 = {
  nodes: [{ children: [], id: "00000000-0000-4000-8000-000000000000", type: "paragraph" }],
  schemaVersion: 4,
  sources: [],
};

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** RFC 8785 for what this test writes: strings, small integers, arrays and objects. */
function jcs(value: Json): string {
  if (Array.isArray(value)) return `[${value.map(jcs).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${jcs(value[key]!)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

type Link = { aiTransferId: string; aiTransferSha256: string };
type State = { canonical: Json; hash: string };

/** One segment of one event: `text` inserted at 1, from the assistant when `link` is given. */
function segmentOf(edit: {
  documentId: string;
  evidenceProfileId: string;
  id: string;
  sequence: number;
  before: State;
  predecessor: string | null;
  text: string;
  link?: Link;
}) {
  const event = {
    sequence: edit.sequence,
    source: edit.link === undefined ? "editor" : "ai-transfer",
    ...(edit.link ?? {}),
    steps: [
      {
        stepType: "replace",
        from: 1,
        to: 1,
        slice: { content: [{ type: "text", text: edit.text }] },
      },
    ],
    touchedNodeIds: [(edit.before.canonical as { nodes: { id: string }[] }).nodes[0]!.id],
    beforeDocumentHash: edit.before.hash,
    afterDocumentHash: "",
  };
  const after = replayer.toCanonical(
    replayer.apply(replayer.load(edit.before.canonical as never), event as never),
  );
  const snapshot = jcs(after as Json);
  const hash = sha256(snapshot);
  event.afterDocumentHash = hash;
  const segment = jcs({
    evidenceSchema: "ductus-evidence-segment-v4",
    canonicalization: "RFC8785-JCS",
    hashAlgorithm: "sha256",
    documentId: edit.documentId,
    sessionId: "sesija-ai-prijenos",
    segmentId: edit.id,
    sequenceFrom: edit.sequence,
    sequenceTo: edit.sequence,
    observedStartedAt: "2026-12-01T10:00:00.000Z",
    observedEndedAt: "2026-12-01T10:00:00.000Z",
    initialDocumentHash: edit.before.hash,
    finalDocumentHash: hash,
    predecessorSegmentHash: edit.predecessor,
    events: [event as unknown as Json],
    captureContext: { editorModel: "prosemirror", transactionFormat: "ductus-edit-steps-v4" },
    evidenceProfileId: edit.evidenceProfileId,
  });
  return {
    segment: Buffer.from(ENCODER.encode(segment)).toString("base64"),
    segmentHash: sha256(segment),
    document: Buffer.from(ENCODER.encode(snapshot)).toString("base64"),
    after: { canonical: after as Json, hash } satisfies State,
  };
}

it("commits a v4 segment bound to the student's own AI transfer record, and refuses every other binding alike", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(INSTITUTION_FIXTURE, "utf8"));
    // The fixture has Dora acknowledge only z1's version 1; she opens her work at version 2.
    await db.exec(`
      INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
      SELECT a.id, 2, pg_temp.id('dora'), a.institution_id
      FROM institution.assignment a WHERE a.id = pg_temp.id('z1')`);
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

    // Ana's and Dora's conversations on z1, each with one answer of the assistant.
    await db.exec(`
      SET LOCAL ROLE ductus_identity;
      INSERT INTO assistant.conversation (id, institution_id, student_id, assignment_id) VALUES
        ('00000000-0000-4000-8000-0000000019c1', pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('z1')),
        ('00000000-0000-4000-8000-0000000019c2', pg_temp.id('fak_a'), pg_temp.id('dora'), pg_temp.id('z1'));
      INSERT INTO assistant.request (id, institution_id, student_id, assignment_id, assignment_version,
        conversation_id, idempotency_key, request_sha256, purpose_catalog_version, purpose_key,
        provider_id, model_id, config_version, state) VALUES
        ('00000000-0000-4000-8000-0000000019a1', pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('z1'), 2,
         '00000000-0000-4000-8000-0000000019c1', '00000000-0000-4000-8000-0000000019d1', repeat('1', 64), 1,
         'proofreading', 'provider-test-a', 'model-test-1', 'test-1', 'reserved'),
        ('00000000-0000-4000-8000-0000000019a2', pg_temp.id('fak_a'), pg_temp.id('dora'), pg_temp.id('z1'), 2,
         '00000000-0000-4000-8000-0000000019c2', '00000000-0000-4000-8000-0000000019d2', repeat('2', 64), 1,
         'proofreading', 'provider-test-a', 'model-test-1', 'test-1', 'reserved');
      INSERT INTO assistant.message (id, conversation_id, institution_id, seq, request_id, role, content, content_sha256) VALUES
        ('00000000-0000-4000-8000-0000000019e1', '00000000-0000-4000-8000-0000000019c1', pg_temp.id('fak_a'), 1,
         '00000000-0000-4000-8000-0000000019a1', 'student_paragraph', 'Anin izmišljeni odlomak.',
         encode(sha256(convert_to('Anin izmišljeni odlomak.', 'UTF8')), 'hex')),
        ('00000000-0000-4000-8000-0000000019e2', '00000000-0000-4000-8000-0000000019c2', pg_temp.id('fak_a'), 1,
         '00000000-0000-4000-8000-0000000019a2', 'student_paragraph', 'Dorin izmišljeni odlomak.',
         encode(sha256(convert_to('Dorin izmišljeni odlomak.', 'UTF8')), 'hex'));
      UPDATE assistant.request SET state = 'sent', sent_at = now()
       WHERE id IN ('00000000-0000-4000-8000-0000000019a1', '00000000-0000-4000-8000-0000000019a2');
      UPDATE assistant.request SET state = 'completed', finished_at = now()
       WHERE id IN ('00000000-0000-4000-8000-0000000019a1', '00000000-0000-4000-8000-0000000019a2');
      RESET ROLE;
    `);
    await db.exec("SET LOCAL ROLE ductus_identity");
    await db.query(
      `INSERT INTO assistant.message (id, conversation_id, institution_id, seq, request_id, role, content, content_sha256)
       VALUES ('00000000-0000-4000-8000-0000000019b1', '00000000-0000-4000-8000-0000000019c1', pg_temp.id('fak_a'), 2,
               '00000000-0000-4000-8000-0000000019a1', 'provider_response', $1, encode(sha256(convert_to($1, 'UTF8')), 'hex')),
              ('00000000-0000-4000-8000-0000000019b2', '00000000-0000-4000-8000-0000000019c2', pg_temp.id('fak_a'), 2,
               '00000000-0000-4000-8000-0000000019a2', 'provider_response', $2, encode(sha256(convert_to($2, 'UTF8')), 'hex'))`,
      [ANA_ANSWER, DORA_ANSWER],
    );
    await db.exec("RESET ROLE");

    const tokenOf = async (name: string) =>
      (await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [name])).rows[0]!
        .token;
    const ana = await tokenOf("ana");
    const dora = await tokenOf("dora");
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

    const opener = createWorkOpener(withActor);
    const anaWork = await opener.openWork(ana, ASSIGNMENT, true, 4);
    if (!anaWork.ok) throw new Error(anaWork.error.code);
    const doraWork = await opener.openWork(dora, ASSIGNMENT, true, 4);
    if (!doraWork.ok) throw new Error(doraWork.error.code);
    const { documentId, documentHash, evidenceProfileId } = anaWork.value;

    // The records, as the editor's route makes them (POST …/ai-transfers).
    const transfers = createAiTransfers(withActor);
    const recordOf = async (token: string, document: string, response: string, text: string) => {
      const made = await transfers.create(token, document, response, text);
      if (made.status !== "ok") throw new Error(made.status);
      return { aiTransferId: made.transferId, aiTransferSha256: made.recordSha256 } satisfies Link;
    };
    const anaRecord = await recordOf(
      ana,
      documentId,
      "00000000-0000-4000-8000-0000000019b1",
      ANA_TEXT,
    );
    const anaSecond = await recordOf(
      ana,
      documentId,
      "00000000-0000-4000-8000-0000000019b1",
      ANA_SECOND,
    );
    const doraRecord = await recordOf(
      dora,
      doraWork.value.documentId,
      "00000000-0000-4000-8000-0000000019b2",
      DORA_TEXT,
    );

    const payloads = new InMemoryEvidencePayloadStore();
    const serviceOf = (acceptV4: boolean) =>
      createEvidenceService({
        committer: createEvidenceCommitter(withActor, signer.provider),
        payloads,
        history: createEvidenceCommitHistory(withActor),
        textReplayerOf: (version) => (version === 4 ? replayer : null),
        acceptV4,
      });
    const actorReader = createActorReader(withActor);
    const running = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: [
        createEvidenceCommitRoute({ actorReader, evidence: serviceOf(false) }),
        createEvidenceCommitRoute({ actorReader, evidence: serviceOf(true), segmentFour: true }),
        ...createAiTransferRoutesFor({ withActor }),
      ],
    });
    try {
      const commit = async (
        tx: string,
        baseRevision: number,
        edit: ReturnType<typeof segmentOf>,
        path = "/api/v1/evidence/commit/v4",
      ) => {
        const answer = await fetch(`http://127.0.0.1:${running.port}${path}`, {
          method: "POST",
          headers: {
            cookie: `__Host-ductus_session=${ana}`,
            origin: ORIGIN,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            "ductus-protocol": "1",
          },
          body: JSON.stringify({
            documentId,
            clientTransactionId: tx,
            baseRevision,
            segments: [edit.segment],
            document: edit.document,
          }),
        });
        return { status: answer.status, body: (await answer.json()) as Record<string, unknown> };
      };
      // R-9: what each reader sees of the transfers the record names.
      const listed = async (token?: string) => {
        const answer = await fetch(
          `http://127.0.0.1:${running.port}/api/v1/works/${documentId}/ai-transfers`,
          token === undefined ? {} : { headers: { cookie: `__Host-ductus_session=${token}` } },
        );
        return { status: answer.status, body: (await answer.json()) as Record<string, unknown> };
      };
      // The records exist, but no revision names one yet.
      expect(await listed(ana)).toEqual({ status: 200, body: { transfers: [] } });

      const zero: State = {
        canonical: REVISION_ZERO_V4,
        hash: documentHash,
      };
      const first = (id: string, link: Link) =>
        segmentOf({
          documentId,
          evidenceProfileId,
          id,
          sequence: 1,
          before: zero,
          predecessor: null,
          text: ANA_TEXT,
          link,
        });
      const refused = { status: 422, body: { status: "invalid" } };

      // Another student's record, no record and another hash: one answer, no revision.
      expect(await commit("tx-ai-strani", 0, first("odsjecak-strani", doraRecord))).toEqual(
        refused,
      );
      expect(
        await commit(
          "tx-ai-nepostojeci",
          0,
          first("odsjecak-nepostojeci", {
            aiTransferId: "00000000-0000-4000-8000-0000000019ff",
            aiTransferSha256: anaRecord.aiTransferSha256,
          }),
        ),
      ).toEqual(refused);
      expect(
        await commit(
          "tx-ai-hash",
          0,
          first("odsjecak-hash", {
            ...anaRecord,
            aiTransferSha256: anaSecond.aiTransferSha256,
          }),
        ),
      ).toEqual(refused);

      const OLD = "/api/v1/evidence/commit";
      const accepted = first("odsjecak-1", anaRecord);
      // evidence.commit.post refuses the very segment the v4 path accepts: nothing stored.
      expect(await commit("tx-ai-1", 0, accepted, OLD)).toEqual(refused);

      // Her own record of this work: revision 1, still the first one, a receipt naming v4.
      const committed = await commit("tx-ai-1", 0, accepted);
      expect(committed).toMatchObject({
        status: 200,
        body: {
          status: "committed",
          revision: 1,
          receipt: {
            status: "signed",
            signedReceipt: { payload: { evidenceSchema: "ductus-evidence-segment-v4" } },
          },
        },
      });
      // The same commit again, after a lost answer: the same revision, not a second event.
      expect(await commit("tx-ai-1", 0, accepted)).toMatchObject({
        status: 200,
        body: { status: "duplicate", duplicate: true, revision: 1 },
      });
      // Sent again through evidence.commit.post: still refused, never a v4 receipt there.
      expect(await commit("tx-ai-1", 0, accepted, OLD)).toEqual(refused);

      // The bound record a second time, in the next segment: refused, no revision 2.
      const next = (id: string, link: Link) =>
        segmentOf({
          documentId,
          evidenceProfileId,
          id,
          sequence: 2,
          before: accepted.after,
          predecessor: accepted.segmentHash,
          text: ANA_SECOND,
          link,
        });
      expect(await commit("tx-ai-2", 1, next("odsjecak-2", anaRecord))).toEqual(refused);
      // Its own unbound record: revision 2.
      const second = next("odsjecak-2b", anaSecond);
      expect(await commit("tx-ai-2b", 1, second)).toMatchObject({
        status: 200,
        body: { status: "committed", revision: 2 },
      });

      const both = await listed(ana);
      expect(both.status).toBe(200);
      const seen = both.body.transfers as { aiTransferId: string }[];
      expect(seen).toEqual(
        seen.map(() => ({
          aiTransferId: expect.any(String) as string,
          transferredAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:00\.000Z$/) as string,
          aiLevel: { key: "partially_allowed", nameHr: "AI pomoć je djelomično dopuštena" },
        })),
      );
      expect(new Set(seen.map((t) => t.aiTransferId))).toEqual(
        new Set([anaRecord.aiTransferId, anaSecond.aiTransferId]),
      );
      expect(seen).toHaveLength(2);
      // Only a recorded submission makes the two transfers visible to her teacher.
      expect(await listed(await tokenOf("vesna"))).toEqual({
        status: 200,
        body: { transfers: [] },
      });
      await withActor(ana, async (tx) => {
        const requested = await tx.query<{ outcome: string; requestId: string }>(
          `SELECT outcome, submission_request_id AS "requestId" FROM app.request_submission($1, 2)`,
          [documentId],
        );
        expect(requested.rows[0]?.outcome).toBe("requested");
        const recorded = await tx.query<{ outcome: string }>(
          "SELECT outcome FROM app.record_submission($1, $2)",
          [requested.rows[0]!.requestId, second.after.hash],
        );
        expect(recorded.rows[0]?.outcome).toBe("recorded");
      });
      expect(await listed(await tokenOf("vesna"))).toEqual(both);
      for (const name of ["dora", "marko", "iva"]) {
        expect((await listed(await tokenOf(name))).status, name).toBe(404);
      }
      expect((await listed()).status).toBe(401);
    } finally {
      await running.close();
    }
  } finally {
    await db.close();
  }
});
