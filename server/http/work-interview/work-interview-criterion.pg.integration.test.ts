import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createWorkInterviewRoutesFor } from "./index.ts";

// OC-54: a question of the interview is linked to a rubric criterion by hand, through the HTTP
// route and the live database roles; the student reads it only while it is in the rubric they
// read. Every person and work is invented (db/main/tests/fixtures/institution.inc: Vesna (A)
// teaches K1, Ana (D) and Dora (E) are students in K1).
const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const VESNA = "A".repeat(43);
const ANA = "D".repeat(43);
const DORA = "E".repeat(43);
const PATH = "/api/v1/works/doc-a/interview";

it("links a question for its teacher only and hides a criterion the student no longer reads", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    await db.exec(`SET CONSTRAINTS ALL DEFERRED;
      SET LOCAL ROLE ductus_evidence;
      INSERT INTO evidence.domain (id, institution_id, region)
        VALUES ('00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'eu-central-1');
      INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
        VALUES ('project-a', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'));
      INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
        VALUES ('doc-a', pg_temp.id('fak_a'), 'project-a', pg_temp.id('ana'), repeat('a', 64));
      INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
        VALUES ('doc-a', pg_temp.id('fak_a'), 0, pg_temp.id('ana'), repeat('a', 64));
      INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
        VALUES ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'),
                encode(sha256(convert_to('Prvi odlomak.', 'UTF8')), 'hex'));
      INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body)
        VALUES ('doc-a', pg_temp.id('fak_a'), 1, 'Prvi odlomak.');
      UPDATE evidence.document SET current_revision = 1,
        current_content_hash = encode(sha256(convert_to('Prvi odlomak.', 'UTF8')), 'hex') WHERE id = 'doc-a';
      SET CONSTRAINTS ALL IMMEDIATE;
      RESET ROLE;`);

    // One connection: the calls, the activity touch included, go one after another.
    let queue: Promise<unknown> = Promise.resolve();
    const withActor: WithActor = (token, run) => {
      const next = queue.then(async () => {
        await db.query("SELECT set_config('app.session_token', $1, true)", [token ?? ""]);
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
      queue = next.catch(() => undefined);
      return next;
    };
    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: createWorkInterviewRoutesFor({ withActor }),
    });
    try {
      const call = (method: string, path: string, token: string, body?: unknown) =>
        fetch(`http://127.0.0.1:${server.port}${path}`, {
          method,
          headers: {
            origin: ORIGIN,
            cookie: `__Host-ductus_session=${token}`,
            ...(body === undefined ? {} : { "content-type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      const questions = async (token: string) =>
        (
          (await (await call("GET", PATH, token)).json()) as {
            questions: Record<string, unknown>[];
          }
        ).questions;
      const add = async (questionText: string) =>
        (
          (await (await call("POST", `${PATH}/questions`, VESNA, { questionText })).json()) as {
            id: string;
          }
        ).id;
      const link = (token: string, id: string, criterion: unknown) =>
        call("PUT", `${PATH}/questions/${id}/criterion`, token, { criterion });
      const sources = { rubricVersion: 0, criterionId: "sources" };

      const id = await add("Kako si birala izvore?");
      expect((await link(VESNA, id, { rubricVersion: 0, criterionId: "nema" })).status).toBe(422);
      expect((await link(DORA, id, sources)).status).toBe(403);
      const linked = await link(VESNA, id, sources);
      expect(linked.status).toBe(200);
      const criterion = { ...sources, title: "workingCriteria.sources" };
      expect(await linked.json()).toMatchObject({ id, criterion });
      expect((await call("POST", `${PATH}/invite`, VESNA)).status).toBe(200);
      expect((await link(ANA, id, null)).status).toBe(403);
      expect((await questions(ANA))[0]).toMatchObject({ id, criterion });

      // The teacher sets a rubric without that criterion: the student's answer carries none.
      await db.exec(`SET LOCAL ROLE ductus_identity;
        INSERT INTO institution.assignment_rubric_version (institution_id, assignment_id, version, criteria, created_by)
          SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), 1, jsonb_build_array(jsonb_build_object(
                   'id', 'tema', 'title', 'Tema rada', 'levels', (
                     SELECT jsonb_agg(jsonb_build_object('label', l, 'descriptor', ''))
                       FROM unnest(ARRAY['Nisko', 'Srednje', 'Visoko']) l))), pg_temp.id('vesna');
        RESET ROLE;`);
      expect((await questions(VESNA))[0]).toMatchObject({ id, criterion });
      expect((await questions(ANA))[0]).not.toHaveProperty("criterion");

      // EF-172, R-30: a question at a saved revision; the student reads the same moment.
      const at = (token: string, atRevision: number) =>
        call("POST", `${PATH}/questions`, token, {
          questionText: "Što se ovdje dogodilo?",
          atRevision,
        });
      const privateQuestion = await at(VESNA, 1);
      expect(privateQuestion.status).toBe(422);
      expect(await privateQuestion.json()).toMatchObject({ code: "invalid_input" });
      expect((await questions(VESNA)).map((q) => q["atRevision"])).toEqual([undefined]);

      const request = await db.query<{ outcome: string }>(
        `SELECT pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$)
                  AS outcome`,
      );
      expect(request.rows[0]?.outcome).toBe("requested");
      expect((await at(VESNA, 1)).status).toBe(422);
      const submission = await db.query<{ outcome: string }>(
        `SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid,%L)',
                   id, content_hash)) AS outcome
            FROM evidence.submission_request WHERE document_id = 'doc-a' AND revision = 1`,
      );
      expect(submission.rows[0]?.outcome).toBe("recorded");

      const asked = await at(VESNA, 1);
      expect(asked.status).toBe(201);
      expect(await asked.json()).toMatchObject({ atRevision: 1 });
      expect((await at(VESNA, 2)).status).toBe(422);
      expect((await at(ANA, 1)).status).toBe(403);
      expect((await at(DORA, 1)).status).toBe(403);
      for (const reader of [VESNA, ANA]) {
        expect((await questions(reader)).map((q) => q["atRevision"])).toEqual([undefined, 1]);
      }

      expect((await link(VESNA, id, null)).status).toBe(200);
      expect((await questions(VESNA))[0]).not.toHaveProperty("criterion");
    } finally {
      await server.close();
      await queue;
    }
  } finally {
    await db.close();
  }
});
