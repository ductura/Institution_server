// The revision plan with marked comments over HTTP on PostgreSQL
// (SRV-PLAN-DORADE): the routes, the store and the functions of
// 20261223620000 together. The teacher of the work confirms a plan from two
// open revision requests; the student of the work and the teacher read the
// same marks; the student asks for a new review, which is the next round of
// the revision send; the teacher cannot ask for it and everyone else gets the
// same 404, as does a request or plan of another work of the same teacher. The rules themselves are pgTAP's,
// db/main/tests/364-collaboration-revision-plan-marks.sql. All values are invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createRevisionPlanMarksRoutesFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const institutionFixture = () =>
  readFileSync(new URL("institution.inc", FIXTURES), "utf8").replace(
    /^CREATE EXTENSION IF NOT EXISTS pgtap;\r?\n/mu,
    "",
  );

const ORIGIN = "https://ductura.example.invalid";
const WORK = "doc-a";
// One letter per person of the shared fixture, in the order of their ids.
const TEACHER = "A".repeat(43); // Vesna, teacher of K1
const STUDENT = "D".repeat(43); // Ana, the student of doc-a
const OTHER_STUDENT = "E".repeat(43); // Dora, another student of K1
const OTHER_TENANT = "I".repeat(43); // Petra, another institution
const ANCHOR = {
  nodeId: "0f0e0d0c-0b0a-4000-8000-000000000001",
  quote: "prvi odlomak",
  prefix: "",
  suffix: " teksta",
  startHint: 0,
  endHint: 12,
};

it("confirms a marked plan, shows it to both sides and opens the next round on the student's request", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(institutionFixture());
    await db.exec(
      readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
        /^\\ir institution\.inc\r?\n/mu,
        "",
      ),
    );
    await db.exec(`
      SET LOCAL ROLE ductus_evidence;
      INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
      SELECT 'doc-a', d.institution_id, 1, 0, d.principal_id, d.current_content_hash
        FROM evidence.document d WHERE d.id = 'doc-a';
      UPDATE evidence.document SET current_revision = 1 WHERE id = 'doc-a';
      -- A second work in the same course and of the same teacher: Dora's doc-d.
      SET CONSTRAINTS ALL DEFERRED;
      INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
      SELECT 'project-d', p.institution_id, p.assignment_id, pg_temp.id('dora')
        FROM evidence.project p WHERE p.id = 'project-a';
      INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
      SELECT 'doc-d', d.institution_id, 'project-d', pg_temp.id('dora'), d.current_content_hash
        FROM evidence.document d WHERE d.id = 'doc-a';
      INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
      SELECT 'doc-d', d.institution_id, n, NULLIF(n - 1, -1), d.principal_id, d.current_content_hash
        FROM evidence.document d, generate_series(0, 1) n WHERE d.id = 'doc-d';
      UPDATE evidence.document SET current_revision = 1 WHERE id = 'doc-d';
      SET CONSTRAINTS ALL IMMEDIATE;
      RESET ROLE;`);
    const withActor: WithActor = (token, run) =>
      exclusive(db, async () => {
        await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
        await db.exec("SET LOCAL ROLE ductus_app");
        try {
          return await run({
            async query<Row>(sql: string, args?: readonly unknown[]) {
              const { rows } = await db.query<Row>(sql, [...(args ?? [])]);
              return { rows, rowCount: rows.length };
            },
          });
        } finally {
          await db.exec("RESET ROLE");
        }
      });
    const openRequest = async (instruction: string, work = WORK) =>
      withActor(TEACHER, async (tx) => {
        const { rows } = await tx.query<{ request_id: string }>(
          "SELECT request_id FROM collaboration.create_revision_request($1, $2::jsonb, $3, 0)",
          [work, JSON.stringify(ANCHOR), instruction],
        );
        return rows[0]!.request_id;
      });
    const first = await openRequest("Navedite izvor izmišljene tvrdnje.");
    const second = await openRequest("Preoblikujte uvod.");
    const doras = await openRequest("Zahtjev na Dorinu radu.", "doc-d");

    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: createRevisionPlanMarksRoutesFor({ withActor }),
    });
    try {
      const base = `http://127.0.0.1:${server.port}/api/v1/works`;
      const cookie = (token: string) => `__Host-ductus_session=${token}`;
      const post = (token: string, path: string, body: unknown) =>
        fetch(`${base}/${path}`, {
          method: "POST",
          headers: {
            cookie: cookie(token),
            origin: ORIGIN,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        });
      const marks = (token: string, work = WORK) =>
        fetch(`${base}/${work}/revision-plan-marks`, { headers: { cookie: cookie(token) } });
      const plan = {
        revision: 1,
        items: [
          { text: "Dodajte izvor.", requestId: first, label: "sources", priority: "required" },
          {
            text: "Preoblikujte uvod.",
            requestId: second,
            label: "structure",
            priority: "recommended",
          },
          { text: "Pazite na zareze.", label: "language", priority: "optional" },
        ],
      };

      // The student and everyone else confirm nothing: the same 404.
      for (const token of [STUDENT, OTHER_STUDENT, OTHER_TENANT]) {
        expect((await post(token, `${WORK}/marked-revision-plans`, plan)).status).toBe(404);
      }
      // The database refuses a request that is not one of this work's open requests.
      const unknown = {
        ...plan,
        items: [{ ...plan.items[0], requestId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" }],
      };
      expect((await post(TEACHER, `${WORK}/marked-revision-plans`, unknown)).status).toBe(422);
      // Nor an open request of another work of the same teacher.
      const foreign = { ...plan, items: [{ ...plan.items[0], requestId: doras }] };
      expect((await post(TEACHER, `${WORK}/marked-revision-plans`, foreign)).status).toBe(422);
      // The same teacher confirms a plan on Dora's work, for the boundary of the review below.
      const dorasPlan = await post(TEACHER, "doc-d/marked-revision-plans", foreign);
      expect(dorasPlan.status).toBe(201);
      const dorasPlanId = ((await dorasPlan.json()) as { id: string }).id;

      const made = await post(TEACHER, `${WORK}/marked-revision-plans`, plan);
      expect(made.status).toBe(201);
      const confirmed = (await made.json()) as {
        id: string;
        items: { id: string; requestId: string | null; label: string; priority: string }[];
      };
      expect(confirmed.items.map((i) => [i.requestId, i.label, i.priority])).toEqual([
        [first, "sources", "required"],
        [second, "structure", "recommended"],
        [null, "language", "optional"],
      ]);

      // Both sides read the same marks; nobody else reads any.
      const expected = confirmed.items.map((i) => ({
        planId: confirmed.id,
        itemId: i.id,
        requestId: i.requestId,
        label: i.label,
        priority: i.priority,
      }));
      for (const token of [TEACHER, STUDENT]) {
        const read = await marks(token);
        expect(read.status).toBe(200);
        expect(await read.json()).toEqual({ marks: expected, reviews: [] });
      }
      for (const token of [OTHER_STUDENT, OTHER_TENANT]) {
        expect((await marks(token)).status).toBe(404);
      }
      expect((await marks(TEACHER, "doc-nema")).status).toBe(404);

      // The review: the teacher and the others get 404, the student opens round 1, once.
      const review = `${WORK}/revision-plans/${confirmed.id}/review`;
      for (const token of [TEACHER, OTHER_STUDENT, OTHER_TENANT]) {
        expect((await post(token, review, { message: null })).status).toBe(404);
      }
      // A plan of another work reads as missing on this one, and the reverse.
      const crossed = `${WORK}/revision-plans/${dorasPlanId}/review`;
      expect((await post(STUDENT, crossed, { message: null })).status).toBe(404);
      expect(
        (
          await post(OTHER_STUDENT, `doc-d/revision-plans/${confirmed.id}/review`, {
            message: null,
          })
        ).status,
      ).toBe(404);
      const asked = await post(STUDENT, review, { message: "Dodala sam izvore." });
      expect(asked.status).toBe(201);
      const answer = (await asked.json()) as { planId: string; round: number; requestedAt: string };
      expect([answer.planId, answer.round]).toEqual([confirmed.id, 1]);
      expect((await post(STUDENT, review, { message: null })).status).toBe(409);
      const after = (await (await marks(STUDENT)).json()) as { reviews: unknown[] };
      expect(after.reviews).toEqual([answer]);
      // It is the revision send itself: the round and the message are there.
      const { rows } = await db.query<{ round: number; message: string }>(
        "SELECT round, message FROM collaboration.revision_send WHERE document_id = 'doc-a'",
      );
      expect(rows).toEqual([{ round: 1, message: "Dodala sam izvore." }]);
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
});
