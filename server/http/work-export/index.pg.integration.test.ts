// ED-D-DOCX-SRV (Daniel 5. 12.): work.export.get with format=docx is live on
// the server, through the real database and the same route server.ts mounts.
// The owner and the teacher of the assignment get the same DOCX of the submitted
// version; another student, an unknown work and no session do not.
// Invented people and text only (the shared fixture of db/main/tests).
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import { createLiveStates, type WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, createWorkExportRouteFor, startServer } from "../index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const DOC = "doc-a";
const WORK_TEXT = "Izmisljeni tekst rada za izvoz u docx.";
const BODY = `{"nodes":[{"children":[{"marks":[],"text":"${WORK_TEXT}","type":"text"}],"id":"00000000-0000-4000-8000-000000000001","type":"paragraph"}],"schemaVersion":1}`;
const DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

it("exports the submitted version as a DOCX for its owner and its teacher, and for no one else", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    await db.exec(
      readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
        /^\\ir institution\.inc\r?\n/mu,
        "",
      ),
    );
    await db.exec(`INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
      SELECT id, institution_id, 'Ana', 'Anić' FROM person WHERE name = 'ana'`);
    const tokenOf = async (name: string) =>
      (await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [name])).rows[0]!
        .token;
    const owner = await tokenOf("ana");
    const teacher = await tokenOf("vesna");
    const otherStudent = await tokenOf("dora");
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
    expect(await createLiveStates(withActor).publish(owner, DOC, null, BODY, 1)).toMatchObject({
      status: "accepted",
    });
    const revision = await db.query<{ outcome: string }>(
      `SELECT pg_temp.call('ana', 'pkg-a', 'demo-export', pg_temp.descriptor(),
                           0, repeat('a', 64), $1, repeat('b', 64)) AS outcome`,
      [BODY],
    );
    expect(revision.rows[0]?.outcome).toBe("reserved");

    const running = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
      routes: [createWorkExportRouteFor({ withActor })],
    });
    try {
      const get = (path: string, token?: string) =>
        fetch(`http://127.0.0.1:${running.port}${path}`, {
          headers: token === undefined ? {} : { cookie: `__Host-ductus_session=${token}` },
        });
      const docxPath = `/api/v1/works/${DOC}/export?format=docx`;

      expect((await get(docxPath, teacher)).status).toBe(404);
      const draft = await get(docxPath, owner);
      expect(draft.status).toBe(200);
      expect(Buffer.from(await draft.arrayBuffer()).toString("utf8")).toContain(WORK_TEXT);
      const requested = await db.query<{ outcome: string }>(
        `SELECT pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$) AS outcome`,
      );
      expect(requested.rows[0]?.outcome).toBe("requested");
      const recorded = await db.query<{ outcome: string }>(
        `SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid,%L)', id, content_hash)) AS outcome
  FROM evidence.submission_request WHERE document_id='doc-a'`,
      );
      expect(recorded.rows[0]?.outcome).toBe("recorded");
      const first = await get(docxPath, owner);
      expect(first.status).toBe(200);
      expect(first.headers.get("content-type")).toBe(DOCX_TYPE);
      // ED-NOV-21-SRV: the owner's file is named by the work, diacritics encoded.
      expect(first.headers.get("content-disposition")).toBe(
        "attachment; filename=\"Ana-Anic_2027_esej_Z1.docx\"; filename*=UTF-8''Ana-Ani%C4%87_2027_esej_Z1.docx",
      );
      const fingerprint = first.headers.get("x-export-snapshot-sha256");
      expect(fingerprint).toMatch(/^[0-9a-f]{64}$/u);
      const bytes = Buffer.from(await first.arrayBuffer());
      // A ZIP (OOXML package) with the main document part and the work's text.
      expect(bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(true);
      expect(bytes.toString("latin1")).toContain("word/document.xml");
      expect(bytes.toString("utf8")).toContain(WORK_TEXT);

      // The same version again, and the teacher of the assignment: the same bytes.
      for (const token of [owner, teacher]) {
        const again = await get(docxPath, token);
        expect(again.status).toBe(200);
        expect(again.headers.get("x-export-snapshot-sha256")).toBe(fingerprint);
        expect(Buffer.from(await again.arrayBuffer()).equals(bytes)).toBe(true);
        // The teacher's file never names the student.
        if (token === teacher) {
          expect(again.headers.get("content-disposition")).toBe('attachment; filename="rad.docx"');
        }
      }

      expect((await get(docxPath, otherStudent)).status).toBe(404);
      expect((await get(`/api/v1/works/doc-unknown/export?format=docx`, owner)).status).toBe(404);
      expect((await get(docxPath)).status).toBe(401);
      expect((await get(`/api/v1/works/${DOC}/export?format=pdf`, owner)).status).toBe(422);
    } finally {
      await running.close();
    }
  } finally {
    await db.close();
  }
});
