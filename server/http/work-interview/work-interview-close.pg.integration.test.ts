import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createWorkInterviewRoutesFor } from "./index.ts";

// OC-55: a question of the interview is closed with a reason after the check for
// a system error, through the HTTP route and the live database roles. Every
// person and work is invented (db/main/tests/fixtures/institution.inc: Vesna (A)
// teaches K1, Ana (D) and Dora (E) are students in K1).
const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const VESNA = "A".repeat(43);
const ANA = "D".repeat(43);
const DORA = "E".repeat(43);
const PATH = "/api/v1/works/doc-a/interview";

it("closes a question once, for its teacher only, and shows the student the reason", async () => {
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
      const close = (token: string, id: string, body: unknown) =>
        call("POST", `${PATH}/questions/${id}/close`, token, body);
      const answer = { systemError: true, reason: "Odlomak je izgubljen pri uvozu." };

      const lost = await add("Zašto nedostaje odlomak?");
      const open = await add("Kako si radila?");
      // Before the invitation the student has read nothing, so nothing is closed (409).
      expect((await close(VESNA, lost, answer)).status).toBe(409);
      expect((await call("POST", `${PATH}/invite`, VESNA)).status).toBe(200);

      // The student and another student close nothing (403); the check is not skipped (422).
      expect((await close(ANA, lost, answer)).status).toBe(403);
      expect((await close(DORA, lost, answer)).status).toBe(403);
      expect((await close(VESNA, lost, { reason: answer.reason })).status).toBe(422);
      expect((await close(VESNA, lost, { ...answer, reason: "   " })).status).toBe(422);
      expect((await questions(ANA)).some((question) => "closing" in question)).toBe(false);

      const closed = await close(VESNA, lost, answer);
      expect(closed.status).toBe(200);
      expect(await closed.json()).toMatchObject({ id: lost, closing: answer });

      // The student reads the closing and its reason; the open question carries none.
      const read = await questions(ANA);
      expect(read.find(({ id }) => id === lost)).toMatchObject({ closing: answer });
      expect(read.find(({ id }) => id === open)).not.toHaveProperty("closing");

      // Final: not closed again (409), not removed (403).
      expect((await close(VESNA, lost, { ...answer, systemError: false })).status).toBe(409);
      expect((await call("DELETE", `${PATH}/questions/${lost}`, VESNA)).status).toBe(403);
      const trail = await db.query<{ kinds: string }>(
        "SELECT string_agg(kind, ',' ORDER BY kind) AS kinds FROM audit.work_interview_event",
      );
      expect(trail.rows[0]!.kinds).toBe("invited,question_closed");
    } finally {
      await server.close();
      await queue;
    }
  } finally {
    await db.close();
  }
});
