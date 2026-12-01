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

    expect((await publishDefinition(0, CRITERION.id)).rows).toEqual([{ version: 1 }]);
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
    expect((await publishDefinition(1, "other")).rows).toEqual([{ version: 2 }]);

    const ownerRead = await read(OWNER);
    expect(ownerRead.status).toBe(200);
    expect(ownerRead.headers.get("cache-control")).toBe("no-store");
    expect(await ownerRead.json()).toEqual({
      publication: { ...projection, criteria: [CRITERION] },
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
