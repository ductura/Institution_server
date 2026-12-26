// ED-POB-63-SRV (docs/contracts/document-schema-v5.md §11 t. 3): which version a new work begins
// in, and that a browser which knows only v4 writes nothing over a v5 work. Through the real open,
// commit and live routes, the real evidence service and the database: a client without
// maxWorkSchemaVersion begins v4, one that sends 5 begins v5, and a work that exists keeps its
// version. On the v5 document of a team, a v4 segment and a v4 live state of either member are
// refused with 422, nothing is stored, and the v5 write that follows continues from the same
// revision. Every person, text and id is invented.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTestDatabase, exclusive } from "../../test-support/database/index.ts";
import { DOMAIN, testSigner } from "../../test-support/pending-receipt/index.ts";
import {
  createActorReader,
  createEvidenceCommitHistory,
  createEvidenceCommitter,
  createLiveStates,
  createWorkOpener,
  type WithActor,
} from "../database/index.ts";
import { createEvidenceService } from "../evidence/index.ts";
import {
  createEditStepsV4Replayer,
  createEditStepsV5Replayer,
  InMemoryEvidencePayloadStore,
} from "../external/storage/index.ts";

import { createEvidenceCommitRoute } from "./evidence-commit.ts";
import { createEvidenceOpenRoute } from "./evidence-open.ts";
import {
  createDatabases,
  createLayers,
  createLiveRoutes,
  type Running,
  startServer,
} from "./index.ts";

const FIXTURE = new URL("../../db/main/tests/fixtures/institution.inc", import.meta.url);
const KEY_ID = "kljuc-izmisljeni-verzija-rada";
const ASSIGNMENT = "00000000-0000-4000-8000-0000000000a1";
const ORIGIN = "https://ductura.example.invalid";
const TEXT = "Izmišljena rečenica.";
const V4_ZERO = "52da86d9b1344b46cf3028d3cf891bbc78a70a860b4c4e481c792a77b66557d5";
const V5_ZERO = "f13ed1c53be800bd11a7d111e386241e95aa31220a9b62d9a5d967899d360cba";
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const base64 = (text: string) => Buffer.from(text, "utf8").toString("base64");

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
/** RFC 8785 for what this test writes: strings, small integers, arrays and objects. */
function jcs(value: Json): string {
  if (Array.isArray(value)) return `[${value.map(jcs).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${jcs(value[key]!)}`).join(",")}}`;
}

type Opened = { documentId: string; evidenceProfileId: string; document: string } & Record<
  string,
  unknown
>;

/** The first segment on `opened` as a client of `version` builds it, with the text typed in. */
function firstSegment(opened: Opened, version: 4 | 5) {
  const replayer = version === 5 ? createEditStepsV5Replayer() : createEditStepsV4Replayer();
  const zero = JSON.parse(Buffer.from(opened.document, "base64").toString("utf8")) as {
    [key: string]: Json;
  };
  // A client that knows only v4 holds the same empty document as v4.
  const before: Json = { ...zero, schemaVersion: version };
  const event = {
    sequence: 1,
    source: "editor",
    steps: [
      { stepType: "replace", from: 1, to: 1, slice: { content: [{ type: "text", text: TEXT }] } },
    ],
    touchedNodeIds: ["00000000-0000-4000-8000-000000000000"],
    beforeDocumentHash: sha256(jcs(before)),
    afterDocumentHash: "",
  };
  const document = jcs(
    replayer.toCanonical(
      replayer.apply(replayer.load(before as never), event as never),
    ) as unknown as Json,
  );
  event.afterDocumentHash = sha256(document);
  const segment = jcs({
    evidenceSchema: "ductus-evidence-segment-v3",
    canonicalization: "RFC8785-JCS",
    hashAlgorithm: "sha256",
    documentId: opened.documentId,
    sessionId: `sesija-v${String(version)}`,
    segmentId: `segment-v${String(version)}`,
    sequenceFrom: 1,
    sequenceTo: 1,
    observedStartedAt: "2026-12-10T09:00:00.000Z",
    observedEndedAt: "2026-12-10T09:00:00.000Z",
    initialDocumentHash: event.beforeDocumentHash,
    finalDocumentHash: event.afterDocumentHash,
    predecessorSegmentHash: null,
    events: [event],
    captureContext: {
      editorModel: "prosemirror",
      transactionFormat: `ductus-edit-steps-v${String(version)}`,
    },
    evidenceProfileId: opened.evidenceProfileId,
  });
  return { segment, document };
}

let db: Awaited<ReturnType<typeof createTestDatabase>>;
let running: Running;
let asActor: WithActor;
const payloads = new InMemoryEvidencePayloadStore();
const tokens = new Map<string, string>();

beforeAll(async () => {
  db = await createTestDatabase("main", { authority: true });
  await db.exec(readFileSync(FIXTURE, "utf8"));
  // Dora has read the notice of Z1, as Ana has in the fixture.
  await db.exec(`
    INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
    VALUES (pg_temp.id('z1'), 2, pg_temp.id('dora'), pg_temp.id('fak_a'));
    SET LOCAL ROLE ductus_evidence;
  `);
  const signer = testSigner(KEY_ID);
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
  for (const row of (await db.query<{ name: string; token: string }>("SELECT name, token FROM tok"))
    .rows) {
    tokens.set(row.name, row.token);
  }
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
  asActor = withActor;
  const actors = createActorReader(withActor);
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: [
      createEvidenceOpenRoute({ actorReader: actors, workOpener: createWorkOpener(withActor) }),
      createEvidenceCommitRoute({
        actorReader: actors,
        evidence: createEvidenceService({
          committer: createEvidenceCommitter(withActor, signer.provider),
          payloads,
          history: createEvidenceCommitHistory(withActor),
          textReplayerOf: (version) =>
            version === 5
              ? createEditStepsV5Replayer()
              : version === 4
                ? createEditStepsV4Replayer()
                : null,
        }),
      }),
      ...createLiveRoutes({
        states: createLiveStates(withActor),
        actors,
        recordActivity: () => Promise.resolve(),
      }),
    ],
  });
});
afterAll(async () => {
  await running.close();
  await db.close();
});

async function send(who: string, method: string, path: string, body: string, headers = {}) {
  const answer = await fetch(`http://127.0.0.1:${String(running.port)}${path}`, {
    method,
    headers: {
      cookie: `__Host-ductus_session=${tokens.get(who)!}`,
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      ...headers,
    },
    body,
  });
  return { status: answer.status, body: (await answer.json()) as Record<string, unknown> };
}
const open = (who: string, more: Record<string, unknown> = {}) =>
  send(
    who,
    "POST",
    "/api/v1/evidence/open",
    JSON.stringify({ assignmentId: ASSIGNMENT, ...more }),
    { "ductus-protocol": "1" },
  );
const commit = (who: string, opened: Opened, version: 4 | 5) => {
  const { segment, document } = firstSegment(opened, version);
  return send(
    who,
    "POST",
    "/api/v1/evidence/commit",
    JSON.stringify({
      documentId: opened.documentId,
      clientTransactionId: `tx-${who}-v${String(version)}`,
      baseRevision: 0,
      segments: [base64(segment)],
      document: base64(document),
    }),
    { "ductus-protocol": "1" },
  );
};
const live = (who: string, opened: Opened, version: 4 | 5) =>
  send(who, "PUT", `/api/v1/live/${opened.documentId}`, firstSegment(opened, version).document, {
    "if-none-match": "*",
  });
const refusesV4 = async (who: string, work: Opened) => {
  expect(await commit(who, work, 4)).toEqual({ status: 422, body: { status: "invalid" } });
  expect((await live(who, work, 4)).status).toBe(422);
};
/** What the database holds of the document. */
async function stored(documentId: string) {
  const { rows } = await db.query<Record<string, unknown>>(
    `SELECT (SELECT current_revision::int FROM evidence.document WHERE id = $1) AS revision,
            (SELECT count(*)::int FROM evidence.document_revision WHERE document_id = $1) AS revisions,
            (SELECT count(*)::int FROM evidence.segment WHERE document_id = $1) AS segments,
            (SELECT count(*)::int FROM collaboration.live_state WHERE document_id = $1) AS live`,
    [documentId],
  );
  return rows[0];
}

describe("the version a new work begins in", () => {
  it("is v4 for a client that does not send maxWorkSchemaVersion, and stays v4 for one that later sends 5", async () => {
    const started = await open("ana", { start: true });
    expect(started).toMatchObject({
      status: 200,
      body: { workSchemaVersion: 4, revisionZeroHash: V4_ZERO, currentRevision: 0 },
    });
    const again = await open("ana", { start: true, maxWorkSchemaVersion: 5 });
    expect(again.body).toEqual(started.body);
  });

  it("is not begun by the version alone", async () => {
    expect(await open("dora", { maxWorkSchemaVersion: 5 })).toEqual({
      status: 409,
      body: { status: "not_started" },
    });
  });
});

describe("a v5 work and a browser that knows only v4", () => {
  it("refuses each v4 write of its author and of a team member, stores nothing, and takes the v5 write after it", async () => {
    const started = await open("dora", { start: true, maxWorkSchemaVersion: 5 });
    expect(started).toMatchObject({
      status: 200,
      body: { workSchemaVersion: 5, revisionZeroHash: V5_ZERO },
    });
    const work = started.body as Opened;

    // Her work becomes the one document of her team, which Ana, whose own work is v4, joins.
    await db.exec(`
      SET LOCAL ROLE ductus_identity;
      INSERT INTO institution.assignment_team_setting
        (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
      VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 3, 'student_choice', 'shared_document', pg_temp.id('vesna'));
      RESET ROLE;
    `);
    await asActor(tokens.get("dora")!, (tx) =>
      tx.query("SELECT app.team_action($1::uuid, 'create', NULL)", [ASSIGNMENT]),
    );
    const team = await db.query<{ teamId: string }>(
      'SELECT team_id AS "teamId" FROM institution.work_team_members_now($1)',
      [ASSIGNMENT],
    );
    await asActor(tokens.get("ana")!, (tx) =>
      tx.query("SELECT app.team_action($1::uuid, 'join', $2::uuid)", [
        ASSIGNMENT,
        team.rows[0]!.teamId,
      ]),
    );
    // Whoever opens or starts it with an old client gets the version first, before any write.
    expect((await open("dora", { start: true })).body).toEqual(started.body);
    expect((await open("ana", { start: true })).body).toEqual(started.body);

    const before = await stored(work.documentId);
    expect(before).toEqual({ revision: 0, revisions: 1, segments: 0, live: 0 });
    for (const who of ["dora", "ana"]) await refusesV4(who, work);
    expect(await stored(work.documentId)).toEqual(before);

    expect((await live("dora", work, 5)).status).toBe(200);
    expect(await commit("dora", work, 5)).toMatchObject({
      status: 200,
      body: { status: "committed", revision: 1 },
    });
    // With v5 text in it, the v4 client still writes nothing over it.
    const after = await stored(work.documentId);
    expect(after).toEqual({ revision: 1, revisions: 2, segments: 1, live: 1 });
    for (const who of ["dora", "ana"]) await refusesV4(who, work);
    expect(await stored(work.documentId)).toEqual(after);
  });
});
