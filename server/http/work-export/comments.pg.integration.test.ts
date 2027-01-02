// ED-POB-58: the Word file with comments over the migrated database as
// ductus_app, through the routes server.ts mounts. Both sides get the published
// comments; a teacher's draft, note and private note are in no file, and
// nobody else gets one. Personas of institution.inc, all invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import { createLiveStates, type WithActor } from "../../database/index.ts";
import {
  createDatabases,
  createLayers,
  createWorkExportChoiceRouteFor,
  createWorkExportCommentsRouteFor,
  startServer,
} from "../index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const DOC = "doc-a";
const NODE = "00000000-0000-4000-8000-000000000001";
const TEXT = "Izmisljeni tekst rada za izvoz.";
const BODY = `{"nodes":[{"children":[{"marks":[],"text":"${TEXT}","type":"text"}],"id":"${NODE}","type":"paragraph"}],"schemaVersion":1}`;
const ANCHOR = {
  nodeId: NODE,
  quote: "tekst",
  prefix: "Izmisljeni ",
  suffix: " rada za izvoz.",
  startHint: 11,
  endHint: 16,
};

it("prints the published comments for both sides and never a draft or a private note", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    await db.exec(
      readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
        /^\\ir institution\.inc\r?\n/mu,
        "",
      ),
    );
    const tokenOf = async (name: string) =>
      (await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [name])).rows[0]!
        .token;
    const ana = await tokenOf("ana");
    const vesna = await tokenOf("vesna");
    const withActor: WithActor = async (token, run) => {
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
    };
    const call = (token: string, sql: string, args: readonly unknown[]) =>
      withActor(token, async (tx) => (await tx.query<{ id: string }>(sql, args)).rows[0]?.id);
    expect(await createLiveStates(withActor).publish(ana, DOC, null, BODY, 1)).toMatchObject({
      status: "accepted",
    });
    const revision = await db.query<{ outcome: string }>(
      `SELECT pg_temp.call('ana', 'pkg-a', 'demo-export', pg_temp.descriptor(),
                           0, repeat('a', 64), $1, repeat('b', 64)) AS outcome`,
      [BODY],
    );
    expect(revision.rows[0]?.outcome).toBe("reserved");
    const checkpoint = await db.query<{ outcome: string }>(
      `SELECT pg_temp.ask_as('ductus_worker', 'anon', format(
         'SELECT app.worker_record_reconstruction_checkpoint(%L::uuid, %L, 1, %L, %L)',
         '00000000-0000-4000-8000-0000000000d1', 'pkg-a', repeat('b', 64), $1::text)) AS outcome`,
      [BODY],
    );
    expect(checkpoint.rows[0]?.outcome).toBe("recorded");

    const running = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
      routes: [
        createWorkExportChoiceRouteFor({ withActor }),
        createWorkExportCommentsRouteFor({ withActor }),
      ],
    });
    try {
      const get = async (route: "choice" | "comments", token?: string, doc = DOC) => {
        const response = await fetch(
          `http://127.0.0.1:${running.port}/api/v1/works/${doc}/export/${route}`,
          { headers: token === undefined ? {} : { cookie: `__Host-ductus_session=${token}` } },
        );
        const bytes = Buffer.from(await response.arrayBuffer());
        return { status: response.status, bytes, text: bytes.toString("utf8") };
      };
      expect((await get("choice", ana)).status).toBe(200);
      expect((await get("choice", vesna)).status).toBe(404);
      expect((await get("comments", vesna)).status).toBe(404);

      expect(
        await call(ana, "SELECT outcome AS id FROM app.request_submission($1, 1)", [DOC]),
      ).toBe("requested");
      const request = await db.query<{ id: string; content_hash: string }>(
        "SELECT id, content_hash FROM evidence.submission_request WHERE document_id = $1",
        [DOC],
      );
      const { id, content_hash: hash } = request.rows[0]!;
      expect(
        await call(ana, "SELECT outcome AS id FROM app.record_submission($1, $2)", [id, hash]),
      ).toBe("recorded");

      const usual = await get("choice", ana);
      expect(usual.status).toBe(200);

      // What only the teacher has: a draft, a note and a private note.
      await call(
        vesna,
        "SELECT collaboration.create_comment_draft_v2($1, $2, NULL, 'must') AS id",
        [DOC, "Tajni nacrt."],
      );
      await call(vesna, "SELECT collaboration.create_teacher_note($1, $2, NULL) AS id", [
        DOC,
        "Tajna biljeska.",
      ]);
      await call(
        vesna,
        "SELECT paragraph_id AS id FROM collaboration.save_private_note($1, $2, $3)",
        [DOC, NODE, "Tajna privatna biljeska."],
      );
      for (const [actor, token] of [
        ["ana", ana],
        ["vesna", vesna],
      ] as const) {
        const answer = await get("comments", token);
        expect(answer.status, actor).toBe(200);
        expect(answer.bytes.equals(usual.bytes)).toBe(true);
      }

      // A published thread at its place, with the student's answer.
      const thread = await call(
        vesna,
        "SELECT collaboration.create_revision_comment($1, $2, $3::jsonb, 1) AS id",
        [DOC, "Pojasni ovu rijec.", JSON.stringify(ANCHOR)],
      );
      await call(ana, "SELECT collaboration.reply_comment($1, $2) AS id", [thread, "Pojasnit cu."]);
      const files = [await get("comments", ana), await get("comments", vesna)];
      expect(files.map((file) => file.status)).toEqual([200, 200]);
      // The student and the teacher get the same file.
      expect(files[0]!.bytes.equals(files[1]!.bytes)).toBe(true);
      const { text } = files[0]!;
      expect(text).toMatch(/commentRangeStart w:id="1"\/><w:r>.{0,300}>tekst</u);
      expect(text).toMatch(/w:author="Nastavnik".*?Pojasni ovu rijec\./su);
      expect(text).toMatch(/w:author="Student".*?Pojasnit cu\./su);
      expect(text).not.toContain("Tajn");
      // The usual export stays as it was.
      expect((await get("choice", ana)).bytes.equals(usual.bytes)).toBe(true);

      for (const other of ["dora", "marko", "tomo"])
        expect((await get("comments", await tokenOf(other))).status).toBe(404);
      expect((await get("comments", ana, "doc-unknown")).status).toBe(404);
      expect((await get("comments")).status).toBe(401);
    } finally {
      await running.close();
    }
  } finally {
    await db.close();
  }
});
