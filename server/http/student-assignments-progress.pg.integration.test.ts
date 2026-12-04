import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive } from "../../test-support/database/index.ts";
import type { WithActor } from "../database/index.ts";
import { createDatabases } from "./databases.ts";
import { createLayers } from "./pipeline.ts";
import { type Running, startServer } from "./start.ts";
import { createStudentAssignmentsProgressRouteFor } from "./student-assignments-progress.ts";

const FIXTURES = new URL("../../db/main/tests/fixtures/", import.meta.url);
const institution = readFileSync(new URL("institution.inc", FIXTURES), "utf8");
const evidence = readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
  /^\\ir institution\.inc\r?\n/mu,
  "",
);
const z1 = "00000000-0000-4000-8000-0000000000a1";
const z3 = "00000000-0000-4000-8000-0000000000a3";
const origin = "https://ductura.example.invalid";
// An invented text of five words, saved as Ana's revision 1 of doc-a.
const BODY = JSON.stringify({
  nodes: [
    {
      children: [{ marks: [], text: "Izmišljeni odlomak od pet riječi", type: "text" }],
      id: "00000000-0000-4000-8000-000000000000",
      type: "paragraph",
    },
  ],
  schemaVersion: 1,
});

it("answers only the caller's own progress, with the word count of the saved text", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let server: Running | undefined;
  try {
    await db.exec(institution);
    await db.exec(evidence);
    await db.query(
      `INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash, created_at)
       VALUES ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.sha($1), '2026-10-20T18:42:00Z')`,
      [BODY],
    );
    await db.query(
      `UPDATE evidence.document SET current_revision = 1, current_content_hash = pg_temp.sha($1) WHERE id = 'doc-a'`,
      [BODY],
    );
    await db.query(
      `INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body, content_hash, created_at)
       VALUES ('doc-a', pg_temp.id('fak_a'), 1, $1, pg_temp.sha($1), now())`,
      [BODY],
    );
    const { rows: actors } = await db.query<{ name: string; token: string }>(
      "SELECT name, token FROM tok",
    );
    const tokens = new Map(actors.map(({ name, token }) => [name, token]));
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
        }
      });
    server = await startServer({
      host: "127.0.0.1",
      port: 0,
      layers: createLayers({ expectedOrigin: origin }),
      databases: createDatabases(),
      routes: [createStudentAssignmentsProgressRouteFor({ withActor })],
    });
    const read = async (actor: string) => {
      const response = await fetch(
        `http://127.0.0.1:${server!.port}/api/v1/student/assignment-progress`,
        {
          headers: tokens.get(actor)
            ? {
                cookie: `__Host-ductus_session=${tokens.get(actor)}`,
                "sec-fetch-site": "same-origin",
              }
            : {},
        },
      );
      return { status: response.status, text: await response.text() };
    };

    const ana = await read("ana");
    expect(ana.status).toBe(200);
    expect(JSON.parse(ana.text)).toEqual({
      assignments: [
        {
          assignmentId: z1,
          wordCount: 5,
          lastEditedAt: "2026-10-20T18:42:00.000Z",
          hasFeedback: false,
          feedbackUnread: false,
        },
      ],
    });
    // No text of the work, no document id and no hash leave the server.
    for (const secret of ["Izmišljeni", "doc-a", "paragraph"])
      expect(ana.text).not.toContain(secret);

    // Dora of the same course has no work: nothing of Ana's.
    expect(JSON.parse((await read("dora")).text)).toEqual({
      assignments: [
        {
          assignmentId: z1,
          wordCount: null,
          lastEditedAt: null,
          hasFeedback: false,
          feedbackUnread: false,
        },
      ],
    });
    // Tomo of fak-b reads only his own Z3 (revision 0 has no kept checkpoint here).
    expect(JSON.parse((await read("tomo")).text)).toMatchObject({
      assignments: [{ assignmentId: z3, wordCount: null, hasFeedback: false }],
    });
    // Vesna teaches K1 and Marko K2: no row, so no field of Ana's work.
    for (const teacher of ["vesna", "marko", "boris"]) {
      expect(JSON.parse((await read(teacher)).text)).toEqual({ assignments: [] });
    }
    for (const actor of ["anon", "expired", "closed", "unknown"]) {
      expect((await read(actor)).status).toBe(401);
    }

    // A published teacher comment is unread feedback for Ana, for no one else.
    const ask = async (actor: string, sql: string) =>
      (await db.query<{ answer: string }>("SELECT pg_temp.ask($1, $2) AS answer", [actor, sql]))
        .rows[0]?.answer;
    expect(
      await ask(
        "vesna",
        `SELECT collaboration.create_comment_draft('doc-a', 'Izmišljeni komentar.', '{"nodeId": "1f0e2d3c-4b5a-4968-8776-655443322110", "quote": "a", "prefix": "", "suffix": "", "startHint": 0, "endHint": 1}')`,
      ),
    ).toMatch(/^[a-f0-9-]{36}$/u);
    expect(
      await ask("vesna", "SELECT count(*)::text FROM collaboration.publish_comments('doc-a')"),
    ).toBe("1");
    expect(JSON.parse((await read("ana")).text)).toMatchObject({
      assignments: [{ assignmentId: z1, wordCount: 5, hasFeedback: true, feedbackUnread: true }],
    });
    expect(JSON.parse((await read("dora")).text)).toMatchObject({
      assignments: [{ hasFeedback: false, feedbackUnread: false }],
    });
  } finally {
    await server?.close();
    await db.close();
  }
});
