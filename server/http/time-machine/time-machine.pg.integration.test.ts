import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import { SHEET_SNAPSHOT, SLIDES_SNAPSHOT } from "../../../test-support/work-snapshots/index.ts";
import {
  createRevisionPoint,
  createWorkVersionsReader,
  type WithActor,
} from "../../database/index.ts";
import { createDatabases, createLayers, startServer, STORAGE_NOT_CONFIGURED } from "../index.ts";

import { createWorkVersionRoute } from "./index.ts";
import { createTimeMachineStore } from "./store.ts";

const fixtures = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const fixture = (name: string) => readFileSync(new URL(`${name}.inc`, fixtures), "utf8");
const document =
  '{"nodes":[{"children":[{"marks":[],"text":"Izmišljeni tekst.","type":"text"}],"id":"a0000000-0000-4000-8000-000000000001","type":"paragraph"}],"schemaVersion":1}';

async function setup(db: TestDatabase, body = document) {
  await db.exec(
    fixture("evidence-acceptance").replace(/^\\ir institution\.inc$/mu, () =>
      fixture("institution"),
    ),
  );
  await db.exec("SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED");
  await db.exec(fixture("mentorship"));
  await db.exec(`
    SET CONSTRAINTS ALL DEFERRED;
    INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
      VALUES ('project-m1', pg_temp.id('fak_a'), pg_temp.id('zm1'), pg_temp.id('ana'));
    INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
      VALUES ('doc-m1', pg_temp.id('fak_a'), 'project-m1', pg_temp.id('ana'), pg_temp.h('a'));
    INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
      VALUES ('doc-m1', pg_temp.id('fak_a'), 0, pg_temp.id('ana'), pg_temp.h('a'));
    INSERT INTO evidence.package (id, institution_id, evidence_domain_id, document_id, project_id,
                                  principal_id, evidence_profile_id, max_payload_bytes)
      SELECT 'pkg-m1', institution_id, evidence_domain_id, 'doc-m1', 'project-m1', principal_id,
             evidence_profile_id, max_payload_bytes FROM evidence.package WHERE id = 'pkg-a';
    SET CONSTRAINTS ALL IMMEDIATE;
    SET CONSTRAINTS evidence.evidence_document_current_revision_fkey DEFERRED;
  `);
  const { rows } = await db.query<{ outcome: string }>(
    `SELECT pg_temp.call('ana', 'pkg-m1', 'zahtjev-m1',
       pg_temp.descriptor(p_package => 'pkg-m1', p_document => 'doc-m1', p_segment => 'segment-m1'),
       0, repeat('a', 64), $1, repeat('b', 64)) AS outcome`,
    [body],
  );
  expect(rows[0]?.outcome).toBe("reserved");
  const recorded = await db.query<{ outcome: string }>(
    `SELECT pg_temp.ask_as('ductus_worker', 'anon', format(
       'SELECT app.worker_record_reconstruction_checkpoint(%L::uuid, %L, 1, %L, %L)',
       '00000000-0000-4000-8000-0000000000d1', 'pkg-m1', repeat('b', 64), $1::text)) AS outcome`,
    [body],
  );
  expect(recorded.rows[0]?.outcome).toBe("recorded");
}

async function submit(db: TestDatabase, body: string) {
  const requested = await db.query<{ outcome: string }>(
    `SELECT pg_temp.ask('ana', 'SELECT outcome FROM app.request_submission(''doc-m1'', 1)') AS outcome`,
  );
  expect(requested.rows[0]?.outcome).toBe("requested");
  const submitted = await db.query<{ outcome: string }>(
    `SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
      (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-m1'), pg_temp.sha($1))) AS outcome`,
    [body],
  );
  expect(submitted.rows[0]?.outcome).toBe("recorded");
}

function actingIn(db: TestDatabase): WithActor {
  return async (actor, read) => {
    const { rows } = await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [
      actor,
    ]);
    await db.exec("SET LOCAL ROLE ductus_app");
    try {
      await db.query("SELECT set_config('app.session_token', $1, true)", [rows[0]?.token ?? ""]);
      return await read({
        async query<Row>(sql: string, parameters?: readonly unknown[]) {
          const { rows } = await db.query<Row>(
            sql,
            parameters === undefined ? undefined : [...parameters],
          );
          return { rows, rowCount: rows.length };
        },
      });
    } finally {
      await db.exec("RESET ROLE");
    }
  };
}

it("E28 shows a named checkpoint and its minute to the active mentor after submission", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await setup(db);
    const withActor = actingIn(db);
    const list = createWorkVersionsReader(withActor);
    const point = createRevisionPoint(withActor);
    const name = "Prije izmjena uvoda";
    expect(await point("ana", "doc-m1", name)).toEqual({
      status: "ok",
      outcome: "saved",
      revision: 1,
    });
    const owner = await list("ana", "doc-m1", null);
    expect(owner).toMatchObject({
      status: "found",
      versions: [
        {
          kind: "checkpoint",
          revision: 1,
          name,
          savedMinute: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/u),
        },
      ],
    });
    expect(await list("marko", "doc-m1", null)).toEqual({
      status: "found",
      versions: [],
      nextBeforeRevision: null,
    });
    const store = createTimeMachineStore(withActor, STORAGE_NOT_CONFIGURED);
    expect(await store.read("marko", "doc-m1", [1])).toEqual({ status: "not_found" });
    expect(await list("dora", "doc-m1", null)).toEqual({ status: "not_found" });

    await submit(db, document);
    const submitted = await list("ana", "doc-m1", null);
    if (owner.status !== "found" || submitted.status !== "found")
      throw new Error("expected versions");
    expect(submitted.versions[0]).toMatchObject({ kind: "submission", revision: 1 });
    expect(submitted.versions.slice(1)).toEqual(owner.versions);
    expect(await list("marko", "doc-m1", null)).toEqual(submitted);
    expect(await store.read("marko", "doc-m1", [1])).toMatchObject({
      status: "found",
      snapshots: [{ body: document }],
    });
    expect(await list("dora", "doc-m1", null)).toEqual({ status: "not_found" });
    await db.exec(
      "UPDATE institution.mentorship SET ended_at = now() WHERE id = pg_temp.id('ms1')",
    );
    expect(await list("marko", "doc-m1", null)).toEqual({ status: "not_found" });
    expect(await store.read("marko", "doc-m1", [1])).toEqual({ status: "not_found" });
    await db.exec("UPDATE institution.mentorship SET ended_at = NULL WHERE id = pg_temp.id('ms1')");
    expect(await list("ana", "doc-m1", null)).toEqual(submitted);
  } finally {
    await db.close();
  }
});

it("reads an exact checkpoint for the owner and only a submitted revision for the active mentor", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await setup(db);
    const withActor = actingIn(db);
    const store = createTimeMachineStore(withActor, STORAGE_NOT_CONFIGURED);
    const list = createWorkVersionsReader(withActor);
    expect(await store.read("anon", "doc-m1", [1])).toEqual({ status: "unauthenticated" });
    const draft = await store.read("ana", "doc-m1", [1]);
    expect(draft).toMatchObject({ status: "found", snapshots: [{ body: document }] });
    // Not submitted yet: no submitted hash, so the route gives no sameAsSubmitted.
    expect(draft).not.toHaveProperty("submittedHash");
    expect(await store.read("marko", "doc-m1", [1])).toEqual({ status: "not_found" });
    expect(await store.read("ana", "doc-m1", [1, 2])).toEqual({ status: "not_found" });
    // Someone else's work, for the one version (work.version.get) and for the
    // list (work.versions.get): the same not_found as a work that does not
    // exist, so neither read tells whether the work is there.
    expect(await list("ana", "doc-m1", null)).toMatchObject({ status: "found" });
    expect(await list("ana", "doc-nepostojeci", null)).toEqual({ status: "not_found" });
    for (const [actor, work] of [
      ["vesna", "doc-m1"],
      ["tomo", "doc-m1"],
      ["marko", "doc-a"],
      ["petra", "doc-a"],
    ] as const) {
      expect(await store.read(actor, work, [1])).toEqual({ status: "not_found" });
      expect(await list(actor, work, null)).toEqual({ status: "not_found" });
    }
    // Vesna teaches the course of doc-a: the contract lets her read its list
    // (pgTAP 152), while the one version stays not_found for her.
    expect(await store.read("vesna", "doc-a", [1])).toEqual({ status: "not_found" });
    expect(await list("vesna", "doc-a", null)).toMatchObject({ status: "found" });

    await submit(db, document);
    const ownerList = await list("ana", "doc-m1", null);
    expect(ownerList).toMatchObject({
      status: "found",
      nextBeforeRevision: null,
    });
    expect(await list("marko", "doc-m1", null)).toEqual(ownerList);
    // PRIKAZ-RADA-SRV-POLJA: the submitted version carries its own hash as the
    // submitted one, for the mentor and for the owner alike.
    const mentorRead = await store.read("marko", "doc-m1", [1]);
    expect(mentorRead).toMatchObject({ status: "found", snapshots: [{ body: document }] });
    const ownerRead = await store.read("ana", "doc-m1", [1]);
    for (const read of [mentorRead, ownerRead]) {
      if (read.status !== "found") throw new Error("expected found");
      expect(read.submittedHash).toBe(read.snapshots[0]!.hash);
    }
    await db.exec(
      "UPDATE institution.mentorship SET ended_at = now() WHERE id = pg_temp.id('ms1')",
    );
    expect(await store.read("marko", "doc-m1", [1])).toEqual({ status: "not_found" });
    expect(await list("marko", "doc-m1", null)).toEqual({ status: "not_found" });
  } finally {
    await db.close();
  }
});

it.each([
  ["slides", SLIDES_SNAPSHOT, { documentKind: "slides", workKind: "slides" }],
  ["spreadsheet", SHEET_SNAPSHOT, { workKind: "spreadsheet" }],
] as const)(
  "answers a submitted %s work to the active mentor, and 404 once the mentorship ended",
  async (_kind, body, kindFields) => {
    const db = await createTestDatabase("main", { authority: true });
    try {
      await setup(db, body);
      const store = createTimeMachineStore(actingIn(db), STORAGE_NOT_CONFIGURED);
      let actor = "marko";
      const running = await startServer({
        host: "127.0.0.1",
        port: 0,
        layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
        databases: createDatabases(),
        // The database knows the actors by name; the cookie only has to be well formed.
        routes: [
          createWorkVersionRoute((_token, documentId, revisions) =>
            store.read(actor, documentId, revisions),
          ),
        ],
      });
      try {
        const get = () =>
          fetch(`http://127.0.0.1:${running.port}/api/v1/works/doc-m1/versions/1`, {
            headers: { cookie: `__Host-ductus_session=${"A".repeat(43)}` },
          });
        // Not submitted yet: the mentor learns nothing of it.
        expect((await get()).status).toBe(404);
        await submit(db, body);
        const read = await get();
        expect(read.status).toBe(200);
        expect(await read.json()).toEqual({
          revision: 1,
          document: body,
          sameAsSubmitted: true,
          ...kindFields,
        });
        actor = "petra";
        expect((await get()).status).toBe(404);
        actor = "marko";
        await db.exec(
          "UPDATE institution.mentorship SET ended_at = now() WHERE id = pg_temp.id('ms1')",
        );
        expect((await get()).status).toBe(404);
      } finally {
        await running.close();
      }
    } finally {
      await db.close();
    }
  },
);
