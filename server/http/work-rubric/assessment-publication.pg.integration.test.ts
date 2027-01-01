// NF-N-OBRAZ-SRV: the three assessment publication routes over HTTP against the migrated
// PostgreSQL. Only the teacher of a submitted graded work publishes; every other teacher,
// co-mentor, administrator and student is the same 403; only the student owner reads, nothing
// before the first publication; a correction names the earlier publication; the drafts route
// publishes the teacher's marked levels without the private notes and is idempotent.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive, settled } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createWorkRubricRoutesFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
// Tokens of db/main/tests/fixtures/institution.inc: one letter per person, by id.
const TEACHER = "A".repeat(43); // vesna, teacher of K1
const OTHER_TEACHER = "B".repeat(43); // marko, teacher of K2
const ADMIN = "C".repeat(43); // iva, administrator
const OWNER = "D".repeat(43); // ana, student of K1, owner of doc-a
const OTHER_STUDENT = "E".repeat(43); // dora, student of K1
const CO_MENTOR = "F".repeat(43); // boris, co-mentor of doc-a by work grant, student of K2
const OTHER_INSTITUTION = "I".repeat(43); // petra
type Publication = { readonly id: string } & Record<string, unknown>;
type Published = { readonly publications: readonly Record<string, unknown>[] };
const INPUT = {
  rubricVersion: 0,
  selectedLevels: [{ criterionId: "sources", level: 1 }],
  feedback: "Izmišljeno obrazloženje.",
};

it("publishes a graded work's levels and justification only to its student, after submission", async () => {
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
    const ids = await db.query<{ z1: string; z2: string }>(
      "SELECT pg_temp.id('z1') AS z1, pg_temp.id('z2') AS z2",
    );
    const { z1: assignmentId, z2: otherAssignmentId } = ids.rows[0]!;

    let publishQueries = 0;
    const withActor: WithActor = (token, run) =>
      exclusive(db, async () => {
        await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
        await db.exec("SET LOCAL ROLE ductus_app");
        try {
          return await run({
            async query<Row>(text: string, values?: readonly unknown[]) {
              if (text.includes("collaboration.publish_assessment")) publishQueries++;
              const { rows } = await db.query<Row>(text, [...(values ?? [])]);
              return { rows, rowCount: rows.length };
            },
          });
        } finally {
          await db.exec("RESET ROLE");
          await db.query("SELECT set_config('app.session_token', '', true)");
        }
      });

    running = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: createWorkRubricRoutesFor({ withActor }),
    });
    const base = `http://127.0.0.1:${running.port}/api/v1`;
    const send = (method: string, path: string, token: string, payload: unknown) =>
      fetch(`${base}${path}`, {
        method,
        headers: {
          cookie: `__Host-ductus_session=${token}`,
          origin: ORIGIN,
          "content-type": "application/json",
        },
        body: JSON.stringify(payload),
      });
    const publish = (token: string, payload: unknown = INPUT, documentId = "doc-a") =>
      send("POST", `/teacher/works/${documentId}/assessment-publication`, token, payload);
    const drafts = (token: string, payload: unknown, assignment = assignmentId) =>
      send("POST", `/teacher/assignments/${assignment}/assessment-publications`, token, payload);
    const read = (token: string, documentId = "doc-a") =>
      fetch(`${base}/works/${documentId}/assessment-publication`, {
        headers: { cookie: `__Host-ductus_session=${token}` },
      });

    // A private mark with a note on the work: the teacher's draft level (D-130).
    const mark = await send("PUT", "/teacher/works/doc-a/rubric/topic", TEACHER, {
      level: 2,
      note: "Izmišljena privatna bilješka.",
    });
    expect(mark.status).toBe(200);

    // Before submission and before any publication.
    expect(await (await read(OWNER)).json()).toEqual({ publication: null });
    expect((await publish(TEACHER)).status).toBe(409);

    await db.exec(`
      SET CONSTRAINTS ALL DEFERRED;
      SET LOCAL ROLE ductus_evidence;
      INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
      VALUES ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('g'));
      INSERT INTO evidence.submission_request (
        id, institution_id, assignment_id, assignment_version, project_id, document_id, principal_id,
        revision, content_hash, requested_at
      )
      VALUES ('00000000-0000-4000-8000-000000336e01', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a',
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
        FROM evidence.submission_request q WHERE q.id = '00000000-0000-4000-8000-000000336e01';
      RESET ROLE;
      INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
      VALUES (pg_temp.id('k2'), pg_temp.id('fak_a'), pg_temp.id('boris'), 'student');
      SET LOCAL ROLE ductus_identity;
      INSERT INTO institution.work_grant (institution_id, assignment_id, student_id, grantee_id, kind, actions,
                                          valid_from, valid_to, granted_by)
      VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('boris'), 'co_mentor',
              '{read_text,comment}', now() - interval '1 day', now() + interval '1 day', pg_temp.id('vesna'));
      RESET ROLE;
    `);
    const submissions = async () =>
      (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM evidence.submission")).rows[0]
        ?.n;
    const submissionsBefore = await submissions();

    // Refusals: one 403 for every actor without the teacher relation and for an unknown work.
    for (const token of [
      OTHER_TEACHER,
      ADMIN,
      OWNER,
      OTHER_STUDENT,
      CO_MENTOR,
      OTHER_INSTITUTION,
    ]) {
      const refused = await publish(token);
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ code: "forbidden" });
      expect(
        (
          await drafts(token, {
            rubricVersion: 0,
            works: [{ documentId: "doc-a", feedback: null }],
          })
        ).status,
      ).toBe(403);
    }
    expect((await publish(TEACHER, INPUT, "doc-missing")).status).toBe(403);
    expect((await publish(TEACHER, INPUT, " doc-a")).status).toBe(404);
    expect((await publish("X".repeat(43))).status).toBe(401);
    expect((await publish(TEACHER, { ...INPUT, points: 10 })).status).toBe(422);
    expect((await publish(TEACHER, { ...INPUT, selectedLevels: [], feedback: null })).status).toBe(
      422,
    );
    expect((await publish(TEACHER, { ...INPUT, rubricVersion: 1 })).status).toBe(409);
    const beforeInvalid = publishQueries;
    expect((await publish(TEACHER, { ...INPUT, feedback: "\u0000" })).status).toBe(422);
    expect(publishQueries).toBe(beforeInvalid);
    expect(await (await read(OWNER)).json()).toEqual({ publication: null });

    // The first publication, a retry and a correction.
    const first = await publish(TEACHER);
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("no-store");
    const firstBody = (await first.json()) as Publication;
    expect(firstBody).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/u),
      ...INPUT,
      replaces: null,
      publishedAt: expect.any(String),
    });
    expect(await (await publish(TEACHER)).json()).toEqual(firstBody);
    const corrected = { ...INPUT, feedback: "Izmišljeno ispravljeno obrazloženje." };
    const correction = (await (await publish(TEACHER, corrected)).json()) as Publication;
    expect(correction).toMatchObject({ ...corrected, replaces: firstBody.id });
    expect(correction.id).not.toBe(firstBody.id);

    const ownerRead = await read(OWNER);
    expect(ownerRead.status).toBe(200);
    expect(ownerRead.headers.get("cache-control")).toBe("no-store");
    expect(await ownerRead.json()).toEqual({ publication: { ...correction, criteria: null } });
    for (const token of [OTHER_STUDENT, CO_MENTOR, TEACHER, ADMIN, OTHER_INSTITUTION]) {
      expect((await read(token)).status).toBe(404);
    }
    expect((await read(OWNER, "doc-missing")).status).toBe(404);

    // Drafts: the marked level, never the private note; a retry adds nothing.
    const draftInput = {
      rubricVersion: 0,
      works: [{ documentId: "doc-a", feedback: "Izmišljeno obrazloženje iz nacrta." }],
    };
    expect(
      (await drafts(TEACHER, { ...draftInput, works: [...draftInput.works, ...draftInput.works] }))
        .status,
    ).toBe(422);
    expect((await drafts(TEACHER, draftInput, otherAssignmentId)).status).toBe(403);
    expect((await drafts(TEACHER, draftInput, "nije-uuid")).status).toBe(404);
    const published = await drafts(TEACHER, draftInput);
    expect(published.status).toBe(200);
    const publishedBody = (await published.json()) as Published;
    expect(publishedBody).toEqual({
      publications: [
        {
          documentId: "doc-a",
          created: true,
          publication: {
            id: expect.any(String),
            rubricVersion: 0,
            selectedLevels: [{ criterionId: "topic", level: 2 }],
            feedback: "Izmišljeno obrazloženje iz nacrta.",
            replaces: correction.id,
            publishedAt: expect.any(String),
          },
        },
      ],
    });
    expect(JSON.stringify(publishedBody)).not.toMatch(/privatna/iu);
    const retry = (await (await drafts(TEACHER, draftInput)).json()) as Published;
    expect(retry.publications[0]).toEqual({ ...publishedBody.publications[0], created: false });
    expect(JSON.stringify(await (await read(OWNER)).json())).not.toMatch(/privatna/iu);

    // ARH-C1: only for the submission the teacher was shown; another one writes nothing.
    const live = (
      await db.query<{ id: string }>(
        "SELECT id FROM evidence.submission WHERE submission_request_id = '00000000-0000-4000-8000-000000336e01'",
      )
    ).rows[0]!.id;
    const draftMark = await send("PUT", "/teacher/works/doc-a/rubric/topic/draft", TEACHER, {
      level: 1,
      note: null,
    });
    expect(draftMark.status).toBe(409);
    const next = { ...INPUT, feedback: "Izmišljeno obrazloženje za viđenu predaju." };
    for (const other of ["00000000-0000-4000-8000-00000000c1ff", null]) {
      expect((await publish(TEACHER, { ...next, expectedSubmissionId: other })).status).toBe(409);
      expect((await publish(OTHER_TEACHER, { ...next, expectedSubmissionId: other })).status).toBe(
        403,
      );
      expect(
        (await drafts(TEACHER, { ...draftInput, expectedSubmissionIds: [other] })).status,
      ).toBe(409);
    }
    expect(
      (await drafts(TEACHER, { ...draftInput, expectedSubmissionIds: [live, live] })).status,
    ).toBe(422);
    expect(await (await read(OWNER)).json()).toMatchObject({
      publication: { feedback: "Izmišljeno obrazloženje iz nacrta." },
    });
    const seen = await drafts(TEACHER, { ...draftInput, expectedSubmissionIds: [live] });
    expect((await seen.json()) as Published).toEqual(retry);
    const bound = await publish(TEACHER, { ...next, expectedSubmissionId: live });
    expect(bound.status).toBe(200);
    const boundBody = (await bound.json()) as Publication;
    expect(boundBody).toMatchObject(next);

    // ARH-S9b: a publication the teacher did not see is not replaced, and a repeated request
    // answers its first publication without bringing it back over a newer one.
    {
      const requestKey = "00000000-0000-4000-8000-00000000AB01";
      const keyed = {
        ...INPUT,
        feedback: "Izmišljeno obrazloženje uz ključ.",
        expectedPublicationId: boundBody.id,
        requestKey,
      };
      for (const expectedPublicationId of [null, "00000000-0000-4000-8000-00000000c1ff"]) {
        expect((await publish(TEACHER, { ...keyed, expectedPublicationId })).status).toBe(409);
      }
      expect((await publish(OTHER_TEACHER, keyed)).status).toBe(403);
      const keyedFirst = await publish(TEACHER, keyed);
      expect(keyedFirst.status).toBe(200);
      const keyedBody = (await keyedFirst.json()) as Publication;
      expect(keyedBody).toMatchObject({ feedback: keyed.feedback, replaces: boundBody.id });
      const newer = { ...INPUT, feedback: "Izmišljeno novije obrazloženje." };
      const newest = await publish(TEACHER, { ...newer, expectedPublicationId: keyedBody.id });
      expect(newest.status).toBe(200);
      const again = await publish(TEACHER, keyed);
      expect(again.status).toBe(200);
      expect(await again.json()).toEqual(keyedBody);
      expect((await publish(TEACHER, { ...newer, requestKey })).status).toBe(409);
      // The same old request without a key is refused by the publication it names.
      expect((await publish(TEACHER, { ...keyed, requestKey: undefined })).status).toBe(409);
      expect(await (await read(OWNER)).json()).toMatchObject({ publication: newer });
    }

    // ARH-S9b: a late repeat with the key does not publish the older justification again.
    {
      const requestKey = "0f0e0d0c-0b0a-4000-8000-00000000397a";
      const keyed = {
        rubricVersion: 0,
        works: [{ documentId: "doc-a", feedback: "Izmišljeno obrazloženje s ključem." }],
        expectedSubmissionIds: [live],
        requestKey,
      };
      const written = (await (await drafts(TEACHER, keyed)).json()) as Published;
      expect(written.publications).toMatchObject([
        { created: true, publication: { feedback: "Izmišljeno obrazloženje s ključem." } },
      ]);
      const upper = await drafts(TEACHER, { ...keyed, requestKey: requestKey.toUpperCase() });
      expect(await upper.json()).toEqual({
        publications: [{ ...written.publications[0], created: false }],
      });
      const newest = (await (await publish(TEACHER, corrected)).json()) as Publication;
      const late = await drafts(TEACHER, keyed);
      expect(late.status).toBe(200);
      expect(await late.json()).toEqual({
        publications: [{ documentId: "doc-a", created: false, publication: newest }],
      });
      expect(await (await read(OWNER)).json()).toMatchObject({ publication: { id: newest.id } });
      expect((await drafts(TEACHER, { ...keyed, works: draftInput.works })).status).toBe(409);
      expect((await drafts(OTHER_TEACHER, keyed)).status).toBe(403);
      expect((await drafts(TEACHER, { ...keyed, requestKey: "nije-uuid" })).status).toBe(422);
    }

    // OC-8, OC-133: a text for one criterion, "not applicable" with its reason, a gap confirmed.
    {
      const criterionExplanations = [
        { criterionId: "topic", explanation: "Izmišljeni tekst kriterija.", notApplicable: false },
        { criterionId: "sources", explanation: "Izmišljeni razlog.", notApplicable: true },
      ];
      const explained = {
        rubricVersion: 0,
        selectedLevels: [{ criterionId: "topic", level: 2 }],
        feedback: null,
        criterionExplanations,
      };
      const [topic, sources] = criterionExplanations;
      for (const refused of [
        { ...explained, unassessedConfirmed: false },
        { ...explained, criterionExplanations: [{ ...topic, notApplicable: true }] },
        { ...explained, criterionExplanations: [{ ...sources, explanation: " " }] },
        { ...explained, criterionExplanations: [sources, sources] },
        { ...explained, criterionExplanations: [{ ...sources, criterionId: "nepoznat" }] },
      ]) {
        expect((await publish(TEACHER, refused)).status).toBe(422);
      }
      for (const token of [OWNER, OTHER_STUDENT, CO_MENTOR, ADMIN, OTHER_INSTITUTION]) {
        expect((await publish(token, explained)).status).toBe(403);
      }
      const done = await publish(TEACHER, { ...explained, unassessedConfirmed: true });
      expect(done.status).toBe(200);
      const body = (await done.json()) as Publication;
      expect(body).toMatchObject(explained);
      expect(await (await read(OWNER)).json()).toEqual({
        publication: { ...body, criteria: null },
      });
      // Two of the longest texts, in letters of two bytes, fit into the request.
      const long = "č".repeat(2000);
      const largest = await publish(TEACHER, {
        ...explained,
        criterionExplanations: criterionExplanations.map((e) => ({ ...e, explanation: long })),
      });
      expect(largest.status).toBe(200);
    }

    // Publishing changed no submission.
    expect(await submissions()).toBe(submissionsBefore);
  } finally {
    await running?.close();
    await settled(db);
    await db.close();
  }
});
