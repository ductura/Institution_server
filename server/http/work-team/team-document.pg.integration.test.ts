// NF-S-TIM-DOK-SRV-2 (Ductus#2071): two members of a team write the team's one
// shared document at the same time, through the real open, commit and record
// routes, the real evidence service and the database. Ana and Dora open the
// same document; each commits in her own session; when both commit on the same
// revision, one is accepted and the other meets the chain's 409 stale_base with
// the state, rebases and goes on. The chain rebuilt from its segments in chain
// order is exactly the document the database holds, and the record the teacher
// and both members read (the same bytes) names the member who sent each
// change. Dora, after leaving the team, sends no segment (404) and reads
// nothing. Every person, text and id is invented.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive } from "../../../test-support/database/index.ts";
import { DOMAIN, testSigner } from "../../../test-support/pending-receipt/index.ts";
import {
  createActorReader,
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

import { createWorkTeamRoutesFor } from "./index.ts";

const INSTITUTION_FIXTURE = new URL(
  "../../../db/main/tests/fixtures/institution.inc",
  import.meta.url,
);
const KEY_ID = "kljuc-izmisljeni-tim-dokument";
const ASSIGNMENT = "00000000-0000-4000-8000-0000000000a1";
const ORIGIN = "https://ductura.example.invalid";
const ENCODER = new TextEncoder();
const replayer = createEditStepsV4Replayer();

// The v4 revision 0 as the contract writes it (document-schema-v4); `http` does not import `domain`.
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
type Event = Record<string, unknown>;

/** One segment of one event of `session`: `text` inserted at the start of the paragraph. */
function segmentOf(edit: {
  documentId: string;
  evidenceProfileId: string;
  session: string;
  id: string;
  sequence: number;
  before: State;
  predecessor: string | null;
  text: string;
}) {
  const event: Event = {
    sequence: edit.sequence,
    source: "editor",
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
  event["afterDocumentHash"] = hash;
  const segment = jcs({
    // A plain editor segment is v3; v4 is only for its own features (an AI transfer, an import).
    evidenceSchema: "ductus-evidence-segment-v3",
    canonicalization: "RFC8785-JCS",
    hashAlgorithm: "sha256",
    documentId: edit.documentId,
    sessionId: edit.session,
    segmentId: edit.id,
    sequenceFrom: edit.sequence,
    sequenceTo: edit.sequence,
    observedStartedAt: "2026-12-10T09:00:00.000Z",
    observedEndedAt: "2026-12-10T09:00:00.000Z",
    initialDocumentHash: edit.before.hash,
    finalDocumentHash: hash,
    predecessorSegmentHash: edit.predecessor,
    events: [event as Json],
    captureContext: { editorModel: "prosemirror", transactionFormat: "ductus-edit-steps-v4" },
    evidenceProfileId: edit.evidenceProfileId,
  });
  return {
    text: segment,
    segment: Buffer.from(ENCODER.encode(segment)).toString("base64"),
    segmentHash: sha256(segment),
    document: Buffer.from(ENCODER.encode(snapshot)).toString("base64"),
    after: { canonical: after as Json, hash } satisfies State,
  };
}

it("two members write the team's one document at once; the chain rebuilds it exactly and names each member", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(INSTITUTION_FIXTURE, "utf8"));
    await db.exec(`
      INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
      SELECT pg_temp.id(n.who), pg_temp.id('fak_a'), n.given, n.family
        FROM (VALUES ('ana', 'Ana', 'Horvat'), ('dora', 'Dora', 'Babić')) AS n (who, given, family);
      INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
      VALUES (pg_temp.id('z1'), 2, pg_temp.id('dora'), pg_temp.id('fak_a'));
      SET LOCAL ROLE ductus_identity;
      -- Z1 was acknowledged before the mode existed (rule 14); the fixture sets it as the table's owner.
      INSERT INTO institution.assignment_team_setting
        (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
      VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 3, 'student_choice', 'shared_document', pg_temp.id('vesna'));
      RESET ROLE;
    `);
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
    const vesna = await tokenOf("vesna");
    const withActor: WithActor = (token, run) =>
      exclusive(db, async () => {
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
      });
    const sql = (token: string, text: string) =>
      withActor(token, (tx) => tx.query(text, [ASSIGNMENT]));

    // Ana makes a team, Dora joins it.
    await sql(ana, "SELECT app.team_action($1::uuid, 'create', NULL)");
    const team = (
      await db.query<{ teamId: string }>(
        'SELECT team_id AS "teamId" FROM institution.work_team_members_now($1)',
        [ASSIGNMENT],
      )
    ).rows[0]!.teamId;
    await withActor(dora, (tx) =>
      tx.query("SELECT app.team_action($1::uuid, 'join', $2::uuid)", [ASSIGNMENT, team]),
    );

    // Both open the same document: the work of the member who starts it becomes the team's.
    const opener = createWorkOpener(withActor);
    const anaWork = await opener.openWork(ana, ASSIGNMENT, true, 4);
    const doraWork = await opener.openWork(dora, ASSIGNMENT, true, 4);
    if (!anaWork.ok || !doraWork.ok) throw new Error("open failed");
    expect(doraWork.value.documentId).toBe(anaWork.value.documentId);
    const { documentId, documentHash, evidenceProfileId } = anaWork.value;

    const payloads = new InMemoryEvidencePayloadStore();
    const evidence = createEvidenceService({
      committer: createEvidenceCommitter(withActor, signer.provider),
      payloads,
      history: createEvidenceCommitHistory(withActor),
      textReplayerOf: (version) => (version === 4 ? replayer : null),
    });
    const running = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: [
        createEvidenceCommitRoute({ actorReader: createActorReader(withActor), evidence }),
        ...createWorkTeamRoutesFor({ withActor }),
      ],
    });
    try {
      const built = new Map<string, string>();
      const commit = async (
        token: string,
        tx: string,
        baseRevision: number,
        edit: ReturnType<typeof segmentOf>,
      ) => {
        built.set(edit.segmentHash, edit.text);
        const answer = await fetch(`http://127.0.0.1:${running.port}/api/v1/evidence/commit`, {
          method: "POST",
          headers: {
            cookie: `__Host-ductus_session=${token}`,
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
      const record = async (token: string, path: string) => {
        const answer = await fetch(`http://127.0.0.1:${running.port}${path}`, {
          headers: { cookie: `__Host-ductus_session=${token}` },
        });
        return { status: answer.status, text: await answer.text() };
      };
      const edit = (
        session: string,
        id: string,
        sequence: number,
        before: State,
        predecessor: string | null,
        text: string,
      ) =>
        segmentOf({
          documentId,
          evidenceProfileId,
          session,
          id,
          sequence,
          before,
          predecessor,
          text,
        });

      // Revision 1 by Ana, revision 2 by Dora on top of it.
      const zero: State = { canonical: REVISION_ZERO_V4, hash: documentHash };
      const a1 = edit("sesija-ana", "ana-1", 1, zero, null, "Anin uvod. ");
      expect(await commit(ana, "tx-ana-1", 0, a1)).toMatchObject({
        status: 200,
        body: { status: "committed", revision: 1 },
      });
      const d1 = edit("sesija-dora", "dora-1", 2, a1.after, a1.segmentHash, "Dorina razrada. ");
      expect(await commit(dora, "tx-dora-1", 1, d1)).toMatchObject({
        status: 200,
        body: { status: "committed", revision: 2 },
      });

      // At the same time, both on revision 2: one is accepted, the other gets the state.
      const a2 = edit("sesija-ana", "ana-2", 3, d1.after, d1.segmentHash, "Anin zaključak. ");
      const d2 = edit("sesija-dora", "dora-2", 3, d1.after, d1.segmentHash, "Dorin zaključak. ");
      const [first, second] = await Promise.all([
        commit(ana, "tx-ana-2", 2, a2),
        commit(dora, "tx-dora-2", 2, d2),
      ]);
      const answers = [first, second];
      const won = answers.findIndex((answer) => answer.status === 200);
      expect(won).toBeGreaterThanOrEqual(0);
      const lost = answers[1 - won]!;
      expect(lost).toMatchObject({
        status: 409,
        body: { status: "stale_base", currentRevision: 3 },
      });
      expect(answers[won]).toMatchObject({ body: { status: "committed", revision: 3 } });
      // The member who lost rebases her text on the new revision and goes on.
      const winner = won === 0 ? a2 : d2;
      const [loserToken, loserSession, loserText] =
        won === 0
          ? [dora, "sesija-dora", "Dorin zaključak. "]
          : [ana, "sesija-ana", "Anin zaključak. "];
      const rebased = edit(
        loserSession,
        "ponovno-4",
        4,
        winner.after,
        winner.segmentHash,
        loserText,
      );
      expect(await commit(loserToken, "tx-ponovno-4", 3, rebased)).toMatchObject({
        status: 200,
        body: { status: "committed", revision: 4 },
      });

      // The reconstruction: the stored chain, in its order, replayed from revision 0.
      const chain = await db.query<{ segmentHash: string }>(
        `SELECT s.segment_hash AS "segmentHash" FROM evidence.segment s WHERE s.document_id = $1 ORDER BY s.sequence_from`,
        [documentId],
      );
      let document = replayer.load(REVISION_ZERO_V4 as never);
      for (const { segmentHash } of chain.rows) {
        const segment = JSON.parse(built.get(segmentHash)!) as { events: Event[] };
        for (const event of segment.events) document = replayer.apply(document, event as never);
      }
      const rebuilt = sha256(jcs(replayer.toCanonical(document) as Json));
      const held = await db.query<{ currentContentHash: string; principals: string }>(
        `SELECT d.current_content_hash AS "currentContentHash",
                (SELECT string_agg(DISTINCT s.principal_id::text, ',') FROM evidence.segment s WHERE s.document_id = d.id) AS principals
           FROM evidence.document d WHERE d.id = $1`,
        [documentId],
      );
      expect(chain.rows).toHaveLength(4);
      expect(rebuilt).toBe(held.rows[0]!.currentContentHash);
      expect(rebuilt).toBe(rebased.after.hash);
      // One chain, one principal (the holder, Ana) in every segment.
      const anaId = (await db.query<{ id: string }>("SELECT pg_temp.id('ana') AS id")).rows[0]!.id;
      expect(held.rows[0]!.principals).toBe(anaId);

      // The record names the member who sent each change, the same bytes for all three.
      const teacher = await record(
        vesna,
        `/api/v1/teacher/assignments/${ASSIGNMENT}/teams/${team}/document`,
      );
      const own = await record(ana, `/api/v1/student/assignments/${ASSIGNMENT}/team/document`);
      const other = await record(dora, `/api/v1/student/assignments/${ASSIGNMENT}/team/document`);
      expect(teacher.status).toBe(200);
      expect(own.text).toBe(teacher.text);
      expect(other.text).toBe(teacher.text);
      const body = JSON.parse(teacher.text) as {
        state: string;
        documentId: string;
        changes: { revision: number; author: { familyName: string } }[];
        notice: string;
      };
      const third = won === 0 ? "Horvat" : "Babić";
      const fourth = won === 0 ? "Babić" : "Horvat";
      expect(body).toMatchObject({ state: "ready", documentId, notice: "not_authorship_evidence" });
      expect(body.changes.map((change) => [change.revision, change.author.familyName])).toEqual([
        [1, "Horvat"],
        [2, "Babić"],
        [3, third],
        [4, fourth],
      ]);

      // Dora leaves: she sends no segment and reads nothing of the team's document.
      await sql(dora, "SELECT app.team_action($1::uuid, 'leave', NULL)");
      const late = edit(
        "sesija-dora",
        "dora-kasno",
        5,
        rebased.after,
        rebased.segmentHash,
        "Kasno. ",
      );
      expect(await commit(dora, "tx-dora-kasno", 4, late)).toEqual({
        status: 404,
        body: { status: "not_found" },
      });
      // Opening gives her no longer the team's document (she has no work of her own on z1).
      expect((await opener.openWork(dora, ASSIGNMENT, false)).ok).toBe(false);
      expect(
        await record(dora, `/api/v1/student/assignments/${ASSIGNMENT}/team/document`),
      ).toMatchObject({
        status: 200,
        text: JSON.stringify({ state: "none" }),
      });
      const count = await db.query<{ n: string }>(
        "SELECT count(*)::text AS n FROM evidence.segment WHERE document_id = $1",
        [documentId],
      );
      expect(count.rows[0]!.n).toBe("4");
    } finally {
      await running.close();
    }
  } finally {
    await db.close();
  }
});
