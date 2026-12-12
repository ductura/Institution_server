// NF-N-PRIGOVOR-SRV: the objection routes and their notification list on a real server over the
// migrated PostgreSQL (migration 20261223040000). Ana objects to the published assessment of her
// submitted doc-a and reads her objection; Vesna, the teacher of Z1, is told, lists it and answers
// once; Ana is told of the answer; a correction links a later publication of the same work. Every
// refusal of a relation is 404 (C-23): another student, a teacher of another course, the
// administrator and someone of another institution; the administrator reads only the trail,
// without a text, a student or a work. A stale publication and a second open objection are 409
// conflict, a period that has passed is 409 not_open, a correction with another work's
// publication is 422, a second answer is 409. notifications.list.get still leaves the kind out.
// Only the fixtures of db/main/tests (invented people, works and texts) are used.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive, settled } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createNotificationsRoutesFor } from "../notifications/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createAssessmentObjectionRoutesFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
// Tokens of db/main/tests/fixtures/institution.inc: one letter per person, by id.
const VESNA = "A".repeat(43); // teacher of K1 and Z1
const MARKO = "B".repeat(43); // teacher of K2
const IVA = "C".repeat(43); // administrator of fak-a
const ANA = "D".repeat(43); // student of K1, owner of doc-a
const DORA = "E".repeat(43); // student of K1, owner of doc-d
const PETRA = "I".repeat(43); // teacher of K3, fak-b
const Z1 = "00000000-0000-4000-8000-0000000000a1";
const Z2 = "00000000-0000-4000-8000-0000000000a2";
const ANA_ID = "00000000-0000-4000-8000-000000000104";
const VESNA_ID = "00000000-0000-4000-8000-000000000101";
const NODE = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const LEVELS = [
  { criterionId: "topic", level: 1 },
  { criterionId: "sources", level: 2 },
];

type Objection = { id: string; state: string; publicationId: string } & Record<string, unknown>;
type Notice = { kind: string; event: string; objectionId: string; documentId: string };

it("an objection reaches the teacher of the work, is answered once, and changes nothing else", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let running: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    await db.exec(
      readFileSync(new URL("institution.inc", FIXTURES), "utf8").replace(
        /^CREATE EXTENSION IF NOT EXISTS pgtap;\r?\n/mu,
        "",
      ),
    );
    await db.exec(
      readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
        /^\\ir institution\.inc\r?\n/mu,
        "",
      ),
    );
    // Ana's doc-a on Z1 is submitted; Dora's doc-d on Z1 exists (as 345-assessment-objection.sql).
    await db.exec(`
      SET CONSTRAINTS ALL DEFERRED;
      SET LOCAL ROLE ductus_evidence;
      INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
      VALUES ('project-d', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'));
      INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
      VALUES ('doc-d', pg_temp.id('fak_a'), 'project-d', pg_temp.id('dora'), pg_temp.h('d'));
      INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
      VALUES ('doc-d', pg_temp.id('fak_a'), 0, NULL, pg_temp.id('dora'), pg_temp.h('d')),
             ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('g'));
      INSERT INTO evidence.submission_request (
        id, institution_id, assignment_id, assignment_version, project_id, document_id, principal_id,
        revision, content_hash, requested_at
      )
      VALUES ('00000000-0000-4000-8000-000000345e11', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a',
              'doc-a', pg_temp.id('ana'), 1, pg_temp.h('g'), now() - interval '1 hour');
      SET CONSTRAINTS ALL IMMEDIATE;
      RESET ROLE;
      INSERT INTO pg_temp.ref VALUES ('z1-due', (SELECT due_at::text FROM institution.assignment_version
        WHERE assignment_id = pg_temp.id('z1') AND version_no = 2));
      SET LOCAL ROLE ductus_evidence;
      INSERT INTO evidence.submission (
        submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
        artifact_hash, requested_at, due_at, recorded_at
      )
      SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision,
             q.content_hash, q.requested_at, (SELECT val::timestamptz FROM pg_temp.ref WHERE name = 'z1-due'),
             q.requested_at + interval '2 seconds'
        FROM evidence.submission_request q WHERE q.id = '00000000-0000-4000-8000-000000345e11';
      RESET ROLE;
    `);

    const withActor: WithActor = (token, run) =>
      exclusive(db, async () => {
        await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
        await db.exec("SET LOCAL ROLE ductus_app");
        try {
          return await run({
            async query<Row>(text: string, values?: readonly unknown[]) {
              const { rows } = await db.query<Row>(text, [...(values ?? [])]);
              return { rows, rowCount: rows.length };
            },
          });
        } finally {
          await db.exec("RESET ROLE");
          await db.query("SELECT set_config('app.session_token', '', true)");
        }
      });
    // The teacher publishes with the existing RPC (teacher.assessment-publication.post).
    const publish = (feedback: string) =>
      withActor(VESNA, async (tx) => {
        const { rows } = await tx.query<{ id: string }>(
          "SELECT id FROM collaboration.publish_assessment('doc-a', 0, $1::jsonb, $2)",
          [JSON.stringify(LEVELS), feedback],
        );
        return rows[0]!.id;
      });
    const count = async (sql: string) =>
      (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`)).rows[0]?.n;

    running = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: [
        ...createAssessmentObjectionRoutesFor({ withActor }),
        ...createNotificationsRoutesFor({ withActor }),
      ],
    });
    const base = `http://127.0.0.1:${running.port}/api/v1`;
    const read = (token: string, path: string) =>
      fetch(`${base}${path}`, {
        headers: { cookie: `__Host-ductus_session=${token}`, "sec-fetch-site": "same-origin" },
      });
    const send = (token: string, path: string, payload: unknown) =>
      fetch(`${base}${path}`, {
        method: "POST",
        headers: {
          cookie: `__Host-ductus_session=${token}`,
          origin: ORIGIN,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: JSON.stringify(payload),
      });
    const own = (token: string, doc = "doc-a") =>
      read(token, `/works/${doc}/assessment-objections`);
    const object = (token: string, payload: unknown, doc = "doc-a") =>
      send(token, `/works/${doc}/assessment-objections`, payload);
    const teacherList = (token: string, assignment = Z1) =>
      read(token, `/teacher/assignments/${assignment}/assessment-objections`);
    const answer = (token: string, objection: string, payload: unknown, assignment = Z1) =>
      send(
        token,
        `/teacher/assignments/${assignment}/assessment-objections/${objection}/answer`,
        payload,
      );
    const notices = async (token: string) => {
      const response = await read(token, "/notifications/assessment-objections");
      expect(response.status).toBe(200);
      return ((await response.json()) as { notifications: Notice[] }).notifications;
    };
    const trail = (token: string, query = "") =>
      read(token, `/institution/assessment-objection-trail${query}`);

    // Before any publication: no window, nothing to object to.
    expect(await (await own(ANA)).json()).toEqual({ window: null, objections: [] });
    const nothing = await object(ANA, { publicationId: NODE, text: "Prigovor." });
    expect(nothing.status).toBe(404);

    const first = await publish("Izmišljeno obrazloženje.");
    const window = (await (await own(ANA)).json()) as { window: Record<string, unknown> };
    expect(window.window).toEqual({
      publicationId: first,
      openUntil: expect.any(String),
      open: true,
    });
    const publications = await count("collaboration.assessment_publication");
    const submissions = await count("evidence.submission");

    // Nobody but the owner objects or reads; every refusal is the same 404.
    for (const token of [DORA, VESNA, MARKO, IVA, PETRA]) {
      const refused = await object(token, { publicationId: first, text: "Tuđi prigovor." });
      expect(refused.status).toBe(404);
      expect((await own(token)).status).toBe(404);
    }
    expect((await own(ANA, "doc-missing")).status).toBe(404);
    expect((await object("X".repeat(43), { publicationId: first, text: "Prigovor." })).status).toBe(
      401,
    );

    // Invalid input: 422 before or in the database; nothing is stored.
    for (const payload of [
      { publicationId: first, text: "   " },
      { publicationId: first, text: "Prigovor\u0007." },
      { publicationId: first, text: "e\u0301" },
      { publicationId: first, text: "Prigovor.", criterionId: "method" },
      { publicationId: first, text: "Prigovor.", grade: "5" },
    ]) {
      expect((await object(ANA, payload)).status).toBe(422);
    }
    // A publication that is not the latest one.
    expect((await object(ANA, { publicationId: NODE, text: "Prigovor." })).status).toBe(409);
    expect(await count("collaboration.assessment_objection")).toBe(0);

    // Ana objects to a criterion and a paragraph.
    const filed = await object(ANA, {
      publicationId: first.toUpperCase(),
      text: "Smatram da je izvor naveden.",
      criterionId: "sources",
      nodeId: NODE.toUpperCase(),
    });
    expect(filed.status).toBe(201);
    expect(filed.headers.get("cache-control")).toBe("no-store");
    const objection = ((await filed.json()) as { objection: Objection }).objection;
    expect(objection).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/u),
      publicationId: first,
      criterionId: "sources",
      nodeId: NODE,
      text: "Smatram da je izvor naveden.",
      state: "received",
      answer: null,
      correctedPublicationId: null,
      createdAt: expect.any(String),
      answeredAt: null,
    });
    // One open objection at a time.
    const second = await object(ANA, { publicationId: first, text: "Još jedan prigovor." });
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ code: "conflict" });
    expect(await (await own(ANA)).json()).toMatchObject({ objections: [objection] });

    // Only the teacher of the work is told and reads it; the others are 404 and told nothing.
    const filedNotices = await notices(VESNA);
    expect(filedNotices).toEqual([
      {
        id: expect.any(String),
        kind: "assessment_objection",
        objectionId: objection.id,
        assignmentId: Z1,
        documentId: "doc-a",
        event: "filed",
        createdAt: expect.any(String),
        readAt: null,
        archivedAt: null,
        snoozedUntil: null,
      },
    ]);
    for (const token of [MARKO, IVA, DORA, ANA, PETRA]) expect(await notices(token)).toEqual([]);
    const inbox = await read(VESNA, "/notifications");
    expect(inbox.status).toBe(200);
    const general = (await inbox.json()) as { notifications: { kind: string }[] };
    expect(general.notifications.map((n) => n.kind)).not.toContain("assessment_objection");
    const unknownCursor = await read(
      VESNA,
      "/notifications/assessment-objections?before=00000000-0000-4000-8000-0000000fffff",
    );
    expect(unknownCursor.status).toBe(404);

    const listed = await teacherList(VESNA);
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({
      objections: [{ ...objection, documentId: "doc-a", studentId: ANA_ID, answeredBy: null }],
    });
    for (const token of [MARKO, IVA, ANA, DORA, PETRA]) {
      expect((await teacherList(token)).status).toBe(404);
    }
    expect((await teacherList(VESNA, Z2)).status).toBe(404);
    expect((await teacherList(VESNA, "nije-uuid")).status).toBe(404);

    // The administrator sees that it exists, never what it says; nobody else reads the trail.
    const adminTrail = await trail(IVA);
    expect(adminTrail.status).toBe(200);
    const events = (await adminTrail.json()) as { events: Record<string, unknown>[] };
    expect(events).toEqual({
      events: [
        {
          id: expect.any(String),
          objectionId: objection.id,
          assignmentId: Z1,
          action: "filed",
          occurredAt: expect.any(String),
        },
      ],
      nextBefore: null,
    });
    expect(JSON.stringify(events)).not.toMatch(new RegExp(`izvor|doc-a|${ANA_ID}`, "u"));
    for (const token of [VESNA, ANA, MARKO]) expect((await trail(token)).status).toBe(403);
    expect((await trail(IVA, "?before=00000000-0000-4000-8000-0000000fffff")).status).toBe(404);
    expect((await trail(IVA, "?before=neispravno")).status).toBe(422);
    expect(await (await trail("H".repeat(43))).json()).toEqual({ events: [], nextBefore: null });

    // Only the teacher of the work answers, validly, once.
    const reply = { outcome: "answered", text: "Izvor nije naveden u popisu." };
    for (const token of [MARKO, IVA, ANA, DORA, PETRA]) {
      expect((await answer(token, objection.id, reply)).status).toBe(404);
    }
    expect((await answer(VESNA, objection.id, reply, Z2)).status).toBe(404);
    expect((await answer(VESNA, NODE, reply)).status).toBe(404);
    expect((await answer(VESNA, objection.id, { ...reply, text: " " })).status).toBe(422);
    expect(
      (
        await answer(VESNA, objection.id, {
          outcome: "corrected",
          text: "x",
          correctedPublicationId: first,
        })
      ).status,
    ).toBe(422);
    const answered = await answer(VESNA, objection.id, reply);
    expect(answered.status).toBe(200);
    expect(await answered.json()).toEqual({
      objection: {
        ...objection,
        state: "answered",
        answer: reply.text,
        answeredAt: expect.any(String),
        documentId: "doc-a",
        studentId: ANA_ID,
        answeredBy: VESNA_ID,
      },
    });
    expect((await answer(VESNA, objection.id, { ...reply, text: "Drugi odgovor." })).status).toBe(
      409,
    );
    expect(await notices(ANA)).toEqual([
      expect.objectContaining({
        objectionId: objection.id,
        event: "answered",
        documentId: "doc-a",
      }),
    ]);
    expect(await notices(DORA)).toEqual([]);

    // A second objection; the teacher corrects by hand and the answer links the correction.
    const again = await object(ANA, {
      publicationId: first,
      text: "Ponovo prigovaram.",
      criterionId: "topic",
    });
    expect(again.status).toBe(201);
    const againId = ((await again.json()) as { objection: Objection }).objection.id;
    const corrected = await publish("Ispravljeno izmišljeno obrazloženje.");
    // Dora's doc-d has an old publication of its own, nine days old: the period has passed.
    const doraPublication = (
      await db.query<{ id: string }>(
        `INSERT INTO collaboration.assessment_publication (
           institution_id, document_id, assignment_id, owner_id, author_id, rubric_version,
           selected_levels, feedback, published_at)
         VALUES (pg_temp.id('fak_a'), 'doc-d', pg_temp.id('z1'), pg_temp.id('dora'),
                 pg_temp.id('vesna'), 0, '[]'::jsonb, 'Staro obrazloženje.', now() - interval '9 days')
         RETURNING id`,
      )
    ).rows[0]!.id;
    const foreign = await answer(VESNA, againId, {
      outcome: "corrected",
      text: "Ispravljeno.",
      correctedPublicationId: doraPublication,
    });
    expect(foreign.status).toBe(422);
    const linked = await answer(VESNA, againId, {
      outcome: "corrected",
      text: "Ispravljeno.",
      correctedPublicationId: corrected.toUpperCase(),
    });
    expect(linked.status).toBe(200);
    expect(await linked.json()).toMatchObject({
      objection: { id: againId, state: "corrected", correctedPublicationId: corrected },
    });
    // The superseded publication may no longer be objected to.
    const stale = await object(ANA, { publicationId: first, text: "Stari prigovor." });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: "conflict" });
    expect(
      ((await (await own(ANA)).json()) as { objections: Objection[] }).objections.map(
        (o) => o.state,
      ),
    ).toEqual(["answered", "corrected"]);

    // After the faculty's period: the window reads closed and an objection is 409 not_open.
    const closed = (await (await own(DORA, "doc-d")).json()) as {
      window: { publicationId: string; open: boolean };
    };
    expect(closed.window).toMatchObject({ publicationId: doraPublication, open: false });
    const late = await object(DORA, { publicationId: doraPublication, text: "Prekasno." }, "doc-d");
    expect(late.status).toBe(409);
    expect(await late.json()).toMatchObject({ code: "not_open" });
    // A longer period of the faculty lets it in.
    await db.exec(
      "UPDATE institution.institution_settings SET assessment_objection_days = 10 WHERE institution_id = pg_temp.id('fak_a')",
    );
    expect(
      (await object(DORA, { publicationId: doraPublication, text: "Na vrijeme." }, "doc-d")).status,
    ).toBe(201);

    // The trail holds every step; nothing else changed but the teacher's own correction.
    const steps = ((await (await trail(IVA)).json()) as { events: { action: string }[] }).events;
    expect(steps.map((e) => e.action).sort()).toEqual(
      ["answered", "corrected", "filed", "filed", "filed"].sort(),
    );
    expect(await count("collaboration.assessment_publication")).toBe((publications ?? 0) + 2);
    expect(await count("evidence.submission")).toBe(submissions);
  } finally {
    await running?.close();
    await settled(db);
    await db.close();
  }
});
