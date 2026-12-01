import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive, settled } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createWorkRubricRoutesFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const WORK = "doc-exercise";
const TEACHER = "A".repeat(43);
const OTHER_TEACHER = "B".repeat(43);
const OTHER_GROUP_TEACHER = "G".repeat(43);
const FOREIGN_TEACHER = "I".repeat(43);
const OWNER = "D".repeat(43);
const OTHER_STUDENT = "E".repeat(43);
const OTHER_INSTITUTION = "J".repeat(43);
const CRITERION = {
  id: "publication",
  title: "Izmišljeni kriterij",
  levels: ["Niže", "Srednje", "Više"].map((label) => ({ label, descriptor: "" })),
};
const INPUT = {
  rubricVersion: 1,
  selectedLevels: [{ criterionId: CRITERION.id, level: 0 }],
  feedback: "Izmišljena objavljena povratna informacija.",
};

it("publishes only explicit feedback and lets only the exercise owner read it through PostgreSQL", async () => {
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
    await db.exec(`
      SET CONSTRAINTS ALL DEFERRED;
      INSERT INTO ref VALUES ('exercise', '00000000-0000-4000-8000-000000307a01');
      INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by, is_practice)
      VALUES (pg_temp.id('exercise'), pg_temp.id('k1'), pg_temp.id('fak_a'), 1, pg_temp.id('vesna'), true);
      INSERT INTO institution.assignment_version (
        assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
        evidence_profile, import_allowed, created_by
      )
      VALUES (pg_temp.id('exercise'), 1, 'Vježba', 'Izmišljena uputa.', 'essay', now(),
              now() + interval '30 days', 'prohibited', '{}', 'basic', false, pg_temp.id('vesna'));
      SET LOCAL ROLE ductus_evidence;
      INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
      VALUES ('project-exercise', pg_temp.id('fak_a'), pg_temp.id('exercise'), pg_temp.id('ana'));
      INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
      VALUES ('doc-exercise', pg_temp.id('fak_a'), 'project-exercise', pg_temp.id('ana'), pg_temp.h('d'));
      INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
      VALUES ('doc-exercise', pg_temp.id('fak_a'), 0, pg_temp.id('ana'), pg_temp.h('d'));
      SET CONSTRAINTS ALL IMMEDIATE;
      RESET ROLE;
    `);

    let publicationQueries = 0;
    const withActor: WithActor = (token, run) =>
      exclusive(db, async () => {
        await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
        await db.exec("SET LOCAL ROLE ductus_app");
        try {
          return await run({
            async query<Row>(text: string, values?: readonly unknown[]) {
              if (text.includes("collaboration.publish_exercise_rubric(")) publicationQueries++;
              const { rows } = await db.query<Row>(text, [...(values ?? [])]);
              return { rows, rowCount: rows.length };
            },
          });
        } finally {
          await db.exec("RESET ROLE");
          await db.query("SELECT set_config('app.session_token', '', true)");
        }
      });

    async function publishDefinition(expectedVersion: number, criterionId: string) {
      return withActor(TEACHER, async (tx) =>
        tx.query<{ version: number }>(
          "SELECT version FROM app.publish_assignment_rubric($1, $2, $3::jsonb)",
          [
            "00000000-0000-4000-8000-000000307a01",
            expectedVersion,
            JSON.stringify([{ ...CRITERION, id: criterionId }]),
          ],
        ),
      );
    }

    running = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: createWorkRubricRoutesFor({ withActor }),
    });
    const base = `http://127.0.0.1:${running.port}/api/v1`;
    const put = (path: string, token: string, payload: unknown) =>
      fetch(`${base}${path}`, {
        method: "PUT",
        headers: {
          cookie: `__Host-ductus_session=${token}`,
          origin: ORIGIN,
          "content-type": "application/json",
        },
        body: JSON.stringify(payload),
      });
    const read = (token: string, documentId = WORK) =>
      fetch(`${base}/works/${documentId}/rubric-publication`, {
        headers: { cookie: `__Host-ductus_session=${token}` },
      });
    const publishPath = `/teacher/works/${WORK}/rubric-publication`;
    const getDefinition = (token?: string, documentId = WORK) =>
      fetch(`${base}/teacher/works/${documentId}/rubric-publication/definition`, {
        headers: token === undefined ? {} : { cookie: `__Host-ductus_session=${token}` },
      });

    expect((await getDefinition()).status).toBe(401);
    expect((await getDefinition("X".repeat(43))).status).toBe(401);
    const defaultDefinition = await getDefinition(TEACHER);
    expect(defaultDefinition.status).toBe(200);
    expect(defaultDefinition.headers.get("cache-control")).toBe("no-store");
    expect(await defaultDefinition.json()).toEqual({ version: 0, criteria: [] });
    expect((await publishDefinition(0, CRITERION.id)).rows).toEqual([{ version: 1 }]);

    const privateMark = await put(`/teacher/works/${WORK}/rubric/publication`, TEACHER, {
      level: 2,
      note: "Izmišljena privatna bilješka.",
    });
    expect(privateMark.status).toBe(200);
    expect(await privateMark.json()).toEqual({
      criterionId: "publication",
      level: 2,
      note: "Izmišljena privatna bilješka.",
    });
    const definition = await getDefinition(TEACHER);
    expect(definition.status).toBe(200);
    expect(await definition.json()).toEqual({ version: 1, criteria: [CRITERION] });
    for (const token of [OWNER, OTHER_STUDENT, OTHER_TEACHER, FOREIGN_TEACHER]) {
      expect((await getDefinition(token)).status).toBe(404);
    }
    for (const documentId of ["doc-a", "doc-missing"]) {
      expect((await getDefinition(TEACHER, documentId)).status).toBe(404);
    }
    expect(await (await read(OWNER)).json()).toEqual({ publication: null });
    expect((await put(publishPath, OWNER, INPUT)).status).toBe(404);
    expect((await put(publishPath, OTHER_TEACHER, INPUT)).status).toBe(404);
    expect((await put("/teacher/works/doc-a/rubric-publication", TEACHER, INPUT)).status).toBe(404);
    expect((await put(publishPath, TEACHER, { ...INPUT, points: 10 })).status).toBe(422);
    expect((await put(publishPath, TEACHER, { ...INPUT, rubricVersion: 0 })).status).toBe(409);

    const published = await put(publishPath, TEACHER, INPUT);
    expect(published.status).toBe(200);
    expect(published.headers.get("cache-control")).toBe("no-store");
    const body = await published.json();
    const projection = { ...INPUT, publishedAt: expect.any(String) };
    expect(body).toEqual(projection);
    expect(await (await put(publishPath, TEACHER, INPUT)).json()).toEqual(body);
    const beforeInvalid = publicationQueries;
    const invalidFeedback = await put(publishPath, TEACHER, { ...INPUT, feedback: "\u0000" });
    expect(invalidFeedback.status).toBe(422);
    expect(await invalidFeedback.json()).toMatchObject({ code: "invalid_input" });
    expect(publicationQueries).toBe(beforeInvalid);
    expect(await (await read(OWNER)).json()).toEqual({
      publication: { ...projection, criteria: [CRITERION] },
    });

    await db.exec(`
      INSERT INTO ref VALUES ('exercise-g1', '00000000-0000-4000-8000-000000307b01'),
                             ('exercise-g2', '00000000-0000-4000-8000-000000307b02');
      UPDATE institution.institution_role SET confirmed_by = pg_temp.id('iva'), confirmed_at = now()
       WHERE user_id = pg_temp.id('nina') AND role = 'teacher';
      INSERT INTO institution.seminar_group (id, course_id, institution_id, name, created_by)
      VALUES (pg_temp.id('exercise-g1'), pg_temp.id('k1'), pg_temp.id('fak_a'), 'Prva grupa', pg_temp.id('vesna')),
             (pg_temp.id('exercise-g2'), pg_temp.id('k1'), pg_temp.id('fak_a'), 'Druga grupa', pg_temp.id('vesna'));
      INSERT INTO institution.seminar_group_teacher (group_id, course_id, institution_id, user_id, assigned_by)
      VALUES (pg_temp.id('exercise-g1'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), pg_temp.id('vesna')),
             (pg_temp.id('exercise-g2'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('nina'), pg_temp.id('vesna'));
      INSERT INTO institution.seminar_group_member (group_id, course_id, institution_id, user_id, assigned_by)
      VALUES (pg_temp.id('exercise-g1'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('vesna')),
             (pg_temp.id('exercise-g2'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('dora'), pg_temp.id('vesna'));
    `);
    const groupDefinition = await getDefinition(OTHER_TEACHER);
    expect(groupDefinition.status).toBe(200);
    expect(await groupDefinition.json()).toEqual({ version: 1, criteria: [CRITERION] });
    expect((await getDefinition(OTHER_GROUP_TEACHER)).status).toBe(404);
    expect((await getDefinition(OTHER_TEACHER, "doc-a")).status).toBe(404);

    const groupInput = { ...INPUT, feedback: "Objava grupe.\n\tDrugi redak." };
    const groupPublication = await put(publishPath, OTHER_TEACHER, groupInput);
    expect(groupPublication.status).toBe(200);
    const groupProjection = { ...groupInput, publishedAt: expect.any(String) };
    expect(await groupPublication.json()).toEqual(groupProjection);
    expect((await put(publishPath, OTHER_GROUP_TEACHER, INPUT)).status).toBe(404);
    expect((await put(publishPath, FOREIGN_TEACHER, INPUT)).status).toBe(404);
    expect(
      (await put("/teacher/works/doc-a/rubric-publication", OTHER_TEACHER, INPUT)).status,
    ).toBe(404);
    expect((await publishDefinition(1, "other")).rows).toEqual([{ version: 2 }]);

    const latestDefinition = await getDefinition(OTHER_TEACHER);
    expect(latestDefinition.status).toBe(200);
    expect(await latestDefinition.json()).toEqual({
      version: 2,
      criteria: [{ ...CRITERION, id: "other" }],
    });
    await db.exec(`
      UPDATE institution.seminar_group_teacher SET valid_from = now() + interval '1 day'
       WHERE group_id = pg_temp.id('exercise-g1') AND user_id = pg_temp.id('marko');
    `);
    expect((await getDefinition(OTHER_TEACHER)).status).toBe(404);
    await db.exec(`
      UPDATE institution.seminar_group_teacher SET valid_from = now()
       WHERE group_id = pg_temp.id('exercise-g1') AND user_id = pg_temp.id('marko');
      INSERT INTO institution.course_assistant (course_id, institution_id, user_id, revoked_at)
      VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), now());
    `);
    expect((await getDefinition(OTHER_TEACHER)).status).toBe(404);

    const ownerRead = await read(OWNER);
    expect(ownerRead.status).toBe(200);
    expect(ownerRead.headers.get("cache-control")).toBe("no-store");
    expect(await ownerRead.json()).toEqual({
      publication: { ...groupProjection, criteria: [CRITERION] },
    });
    for (const token of [OTHER_STUDENT, OTHER_INSTITUTION, TEACHER]) {
      expect((await read(token)).status).toBe(404);
    }
    expect((await read(OWNER, "doc-a")).status).toBe(404);
  } finally {
    await running?.close();
    await settled(db);
    await db.close();
  }
});
