// PASTE-IZVOR-SRV (docs/contracts/paste-source-v1.md): POST
// /api/v1/evidence/commit/paste (evidence.commit-paste.post) takes a v4
// segment whose paste names its source, a Ductura document (pasteOrigin
// ductura-document) or the outside (pasteExternal), through the real route
// factory of server.ts (createEvidenceCommitRouteFor with segmentFour and
// pasteSource), service and database. The same segments are 422 on
// /commit and /commit/v4 and store nothing; an AI response as the paste origin
// stays 422 on the paste path too. The import path adds a confirmed M8 insert. Every person, text and id is invented.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { fakeDocx } from "../../test-support/cloud-drive-fake/index.ts";
import { createTestDatabase, type TestDatabase } from "../../test-support/database/index.ts";
import { DOMAIN, testSigner } from "../../test-support/pending-receipt/index.ts";
import { createActorReader, createWorkOpener, type WithActor } from "../database/index.ts";
import {
  createEditStepsV4Replayer,
  InMemoryEvidencePayloadStore,
} from "../external/storage/index.ts";
import {
  createDatabases,
  createEvidenceCommitRouteFor,
  createLayers,
  startServer,
} from "./index.ts";

import { createImportRoutesFor } from "./import/index.ts";

const INSTITUTION_FIXTURE = new URL(
  "../../db/main/tests/fixtures/institution.inc",
  import.meta.url,
);
const KEY_ID = "kljuc-izmisljeni-izvor-lijepljenja";
const ASSIGNMENT = "00000000-0000-4000-8000-0000000000a1";
const ORIGIN = "https://ductura.example.invalid";
const ENCODER = new TextEncoder();
const replayer = createEditStepsV4Replayer();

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

type State = { canonical: Json; hash: string };
type Source =
  | { pasteOrigin: Json }
  | { pasteExternal: Json }
  | { importId: string; importManifestSha256: string };
const assigned = "56255150-bdfa-4980-bff0-eb0d9c96eb24";

/** Ordinary file import into the empty v4 work, as recorded by the editor. */
function importSteps(text: string) {
  const pos = text.length + 2;
  return [
    {
      stepType: "replace",
      from: 0,
      to: 0,
      slice: {
        content: [
          {
            type: "paragraph",
            attrs: { nodeId: null, variantGroup: null },
            content: [{ type: "text", text }],
          },
        ],
      },
    },
    {
      stepType: "replace",
      from: pos,
      to: pos + 2,
      removedSha256: "4816c30b2bd2632cb50bc18cb0661dcb951358533a0be388d250479efab2d990",
    },
    { stepType: "attr", attr: "nodeId", pos: 0, value: assigned },
  ];
}

/** One segment of one paste or file import, with its source. */
function segmentOf(edit: {
  documentId: string;
  evidenceProfileId: string;
  id: string;
  sequence: number;
  before: State;
  predecessor: string | null;
  text: string;
  source: Source;
}) {
  const imported = "importId" in edit.source;
  const event = {
    sequence: edit.sequence,
    source: imported ? "import" : "paste",
    ...edit.source,
    steps: imported
      ? importSteps(edit.text)
      : [
          {
            stepType: "replace",
            from: 1,
            to: 1,
            slice: { content: [{ type: "text", text: edit.text }] },
          },
        ],
    touchedNodeIds: imported
      ? [assigned]
      : [(edit.before.canonical as { nodes: { id: string }[] }).nodes[0]!.id],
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
    sessionId: "sesija-izvor-lijepljenja",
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

async function stored(db: TestDatabase, documentId: string) {
  const { rows } = await db.query<{ revisions: number; segments: number }>(
    `SELECT
       (SELECT count(*)::int FROM evidence.document_revision
         WHERE document_id = $1 AND revision > 0) AS revisions,
       (SELECT count(*)::int FROM evidence.segment WHERE document_id = $1) AS segments`,
    [documentId],
  );
  return rows[0]!;
}

it("accepts the source of a paste on /commit/paste through the route factory of server.ts", () =>
  checkCommit("paste"));
it("accepts an exact confirmed M8 import only on /commit/import, once per base", () =>
  checkCommit("import"));

async function checkCommit(scenario: "paste" | "import") {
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
    const anaWork = await opener.openWork(ana, ASSIGNMENT, true);
    if (!anaWork.ok) throw new Error(anaWork.error.code);
    const doraWork = await opener.openWork(dora, ASSIGNMENT, true);
    if (!doraWork.ok) throw new Error(doraWork.error.code);
    const { documentId, documentHash, evidenceProfileId } = anaWork.value;

    // The four commit routes exactly as server.ts mounts them.
    const main = { withActor, actorReader: createActorReader(withActor) } as unknown as Parameters<
      typeof createEvidenceCommitRouteFor
    >[0];
    const deps = { signer: signer.provider, payloads: new InMemoryEvidencePayloadStore() };
    const running = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: [
        createEvidenceCommitRouteFor(main, deps),
        createEvidenceCommitRouteFor(main, deps, true),
        createEvidenceCommitRouteFor(main, deps, true, true),
        createEvidenceCommitRouteFor(main, deps, true, true, true),
        ...createImportRoutesFor(main),
      ],
    });
    try {
      const commit = async (
        tx: string,
        baseRevision: number,
        edit: ReturnType<typeof segmentOf>,
        path: string,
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
      const OLD = "/api/v1/evidence/commit";
      const FOUR = "/api/v1/evidence/commit/v4";
      const PASTE = "/api/v1/evidence/commit/paste";
      const refused = { status: 422, body: { status: "invalid" } };
      const committedAt = (revision: number) => ({
        status: 200,
        body: {
          status: "committed",
          revision,
          receipt: {
            status: "signed",
            signedReceipt: { payload: { evidenceSchema: "ductus-evidence-segment-v4", revision } },
          },
        },
      });

      if (scenario === "import") {
        const IMPORT = "/api/v1/evidence/commit/import";
        const text = "Žaba.";
        const url = `http://127.0.0.1:${running.port}/api/v1/works/${documentId}/imports`;
        const post = (target: string, body: unknown) =>
          fetch(target, {
            method: "POST",
            headers: {
              origin: ORIGIN,
              "content-type": "application/json",
              cookie: `__Host-ductus_session=${ana}`,
            },
            body: JSON.stringify(body),
          });
        const preview = await post(url, {
          fileBase64: Buffer.from(fakeDocx(text)).toString("base64"),
          fileName: "Primjer.docx",
          requestKey: "0f0f0f0f-0000-4000-8000-0000000000ab",
        });
        expect(preview.status).toBe(201);
        const { importId, manifestSha256 } = (await preview.json()) as {
          importId: string;
          manifestSha256: string;
        };
        const insert = (words: string) =>
          segmentOf({
            documentId,
            evidenceProfileId,
            text: words,
            sequence: 1,
            predecessor: null,
            id: "odsjecak-uvoz",
            before: { canonical: REVISION_ZERO_V4, hash: documentHash },
            source: { importId, importManifestSha256: manifestSha256 },
          });
        const edit = insert(text);
        const tx = "tx-uvoz-1";
        expect(await commit(tx, 0, edit, IMPORT)).toEqual(refused);
        expect(
          (await post(`${url}/${importId}/confirm`, { importId, manifestSha256 })).status,
        ).toBe(200);
        for (const path of [OLD, FOUR, PASTE])
          expect(await commit(tx, 0, edit, path)).toEqual(refused);
        expect(await commit(tx, 0, insert("Riba."), IMPORT)).toEqual(refused);
        expect(await stored(db, documentId)).toEqual({ revisions: 0, segments: 0 });
        const accepted = await commit(tx, 0, edit, IMPORT);
        expect(accepted).toMatchObject(committedAt(1));
        expect(await commit(tx, 0, edit, IMPORT)).toMatchObject({
          status: 200,
          body: {
            status: "duplicate",
            duplicate: true,
            revision: 1,
            receipt: accepted.body.receipt,
          },
        });
        expect(await commit("tx-uvoz-2", 0, edit, IMPORT)).toMatchObject({
          status: 409,
          body: { status: "stale_base" },
        });
        expect(await commit("tx-uvoz-2", 1, edit, IMPORT)).toEqual(refused);
        expect(await stored(db, documentId)).toEqual({ revisions: 1, segments: 1 });
        return;
      }

      // Revision 1: a paste from Word.
      const WORD_TEXT = "Izmišljeni odlomak iz uređivača teksta.";
      const fromWord = segmentOf({
        documentId,
        evidenceProfileId,
        id: "odsjecak-word",
        sequence: 1,
        before: { canonical: REVISION_ZERO_V4, hash: documentHash },
        predecessor: null,
        text: WORD_TEXT,
        source: { pasteExternal: "word" },
      });
      expect(await commit("tx-izvor-1", 0, fromWord, OLD)).toEqual(refused);
      expect(await commit("tx-izvor-1", 0, fromWord, FOUR)).toEqual(refused);
      expect(await stored(db, documentId)).toEqual({ revisions: 0, segments: 0 });
      expect(await commit("tx-izvor-1", 0, fromWord, PASTE)).toMatchObject(committedAt(1));
      expect(await stored(db, documentId)).toEqual({ revisions: 1, segments: 1 });

      // Revision 2: a paste from the same work (refId is the work's own document).
      const SAME_TEXT = "Izmišljeni";
      const fromSameWork = segmentOf({
        documentId,
        evidenceProfileId,
        id: "odsjecak-isti-rad",
        sequence: 2,
        before: fromWord.after,
        predecessor: fromWord.segmentHash,
        text: SAME_TEXT,
        source: {
          pasteOrigin: {
            kind: "ductura-document",
            refId: documentId,
            textSha256: sha256(SAME_TEXT),
          },
        },
      });
      expect(await commit("tx-izvor-2", 1, fromSameWork, FOUR)).toEqual(refused);
      expect(await stored(db, documentId)).toEqual({ revisions: 1, segments: 1 });
      expect(await commit("tx-izvor-2", 1, fromSameWork, PASTE)).toMatchObject(committedAt(2));

      // An AI response as the paste origin has no verdict at acceptance: 422 here too.
      const OTHER_TEXT = "Dorin izmišljeni izraz";
      const asAiResponse = segmentOf({
        documentId,
        evidenceProfileId,
        id: "odsjecak-ai-odgovor",
        sequence: 3,
        before: fromSameWork.after,
        predecessor: fromSameWork.segmentHash,
        text: OTHER_TEXT,
        source: {
          pasteOrigin: {
            kind: "ai-response",
            refId: doraWork.value.documentId,
            textSha256: sha256(OTHER_TEXT),
          },
        },
      });
      expect(await commit("tx-izvor-3", 2, asAiResponse, PASTE)).toEqual(refused);
      expect(await stored(db, documentId)).toEqual({ revisions: 2, segments: 2 });

      // Revision 3: another student's document is a claim of shape only; it is
      // accepted and its verdict (contract, "Presuda") is "not observed" later.
      const fromForeign = segmentOf({
        documentId,
        evidenceProfileId,
        id: "odsjecak-strani-dokument",
        sequence: 3,
        before: fromSameWork.after,
        predecessor: fromSameWork.segmentHash,
        text: OTHER_TEXT,
        source: {
          pasteOrigin: {
            kind: "ductura-document",
            refId: doraWork.value.documentId,
            textSha256: sha256(OTHER_TEXT),
          },
        },
      });
      expect(await commit("tx-izvor-3b", 2, fromForeign, PASTE)).toMatchObject(committedAt(3));
      // The same commit again after a lost answer: the same revision, not a fourth.
      expect(await commit("tx-izvor-3b", 2, fromForeign, PASTE)).toMatchObject({
        status: 200,
        body: { status: "duplicate", duplicate: true, revision: 3 },
      });
      expect(
        await commit("tx-izvor-3b", 2, fromForeign, "/api/v1/evidence/commit/import"),
      ).toMatchObject({
        status: 200,
        body: { status: "duplicate", revision: 3 },
      });
      expect(await stored(db, documentId)).toEqual({ revisions: 3, segments: 3 });
    } finally {
      await running.close();
    }
  } finally {
    await db.close();
  }
}
