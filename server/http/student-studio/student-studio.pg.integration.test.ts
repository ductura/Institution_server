// STUDIO-UGR-S7 (docs/contracts/student-studio-v1.md) over the real database
// and the routes server.ts mounts. Ana's work doc-a is submitted first; then
// - S-5: she still reads and writes her notebook, and no one else does (T2);
// - T6: the submission, the work's evidence, its DOCX export, its evidence
//   export and its origin composition are byte for byte the same before and
//   after her notebook is saved;
// - T8: her own-data download carries her notebook and not the teacher's.
// Personas and documents of db/main/tests/fixtures; every text is invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive } from "../../../test-support/database/index.ts";
import { NOTICE } from "../../../test-support/evidence-export/index.ts";
import { unzipStored } from "../../../test-support/portable-record/index.ts";
import { createLiveStates, createMyDataExports, type WithActor } from "../../database/index.ts";
import {
  createDatabases,
  createEvidenceExportRouteFor,
  createLayers,
  createMyDataExportRoutes,
  createOriginCompositionRoutesFor,
  createTeacherStudioRoutesFor,
  createWorkExportRouteFor,
  startServer,
} from "../index.ts";

import { createStudentStudioRoutesFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const DOC = "doc-a";
const BODY = `{"nodes":[{"children":[{"marks":[],"text":"Izmisljeni tekst predanog rada.","type":"text"}],"id":"00000000-0000-4000-8000-000000000001","type":"paragraph"}],"schemaVersion":1}`;
const NOTE = JSON.stringify({ dnevnik: ["Pripremiti obranu nakon predaje."] });
const TEACHER_NOTE = JSON.stringify({ nastavnik: "Pitati za treći izvor." });

it("keeps the notebook writable after submission, outside the work, and in the own-data export", async () => {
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
    const withActor: WithActor = (token, run) =>
      exclusive(db, async () => {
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
    const ana = await tokenOf("ana");

    // Ana's work, saved and submitted.
    expect(await createLiveStates(withActor).publish(ana, DOC, null, BODY, 1)).toMatchObject({
      status: "accepted",
    });
    const outcome = async (sql: string, args: unknown[] = []) =>
      (await db.query<{ outcome: string }>(sql, args)).rows[0]?.outcome;
    expect(
      await outcome(
        `SELECT pg_temp.call('ana', 'pkg-a', 'studio-s7', pg_temp.descriptor(),
                             0, repeat('a', 64), $1, repeat('b', 64)) AS outcome`,
        [BODY],
      ),
    ).toBe("reserved");
    expect(
      await outcome(
        `SELECT pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$) AS outcome`,
      ),
    ).toBe("requested");
    expect(
      await outcome(
        `SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
           (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a'), pg_temp.sha($1))) AS outcome`,
        [BODY],
      ),
    ).toBe("recorded");

    const running = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: [
        ...createStudentStudioRoutesFor({ withActor }),
        ...createTeacherStudioRoutesFor({ withActor }),
        createWorkExportRouteFor({ withActor }),
        ...createOriginCompositionRoutesFor({ withActor }),
        createEvidenceExportRouteFor(
          { withActor },
          { payloads: { readImmutable: async () => ({ status: "not_found" }) } },
          NOTICE.serverVersion,
        ),
        ...createMyDataExportRoutes({
          exports: createMyDataExports(withActor),
          recordActivity: async () => undefined,
        }),
      ],
    });
    try {
      const base = `http://127.0.0.1:${running.port}/api/v1`;
      const cookie = (token: string) => `__Host-ductus_session=${token}`;
      const get = (path: string, token: string) =>
        fetch(`${base}${path}`, { headers: { cookie: cookie(token) } });
      const write = (method: string, path: string, token: string, body: unknown) =>
        fetch(`${base}${path}`, {
          method,
          headers: {
            cookie: cookie(token),
            origin: ORIGIN,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        });
      const bytes = async (path: string) => {
        const answer = await get(path, ana);
        expect(answer.status, path).toBe(200);
        return Buffer.from(await answer.arrayBuffer()).toString("base64");
      };
      // Every row of the work's evidence and submission, read past RLS.
      const tables = async () => {
        const { rows } = await db.query<{ name: string; digest: string | null; n: number }>(`
          SELECT c.oid::regclass::text AS name, (xpath('/row/n/text()',
                   query_to_xml(format('SELECT count(*) AS n FROM %s', c.oid::regclass), false, true, '')))[1]::text::int AS n,
                 (xpath('/row/d/text()', query_to_xml(format(
                   'SELECT md5(string_agg(t::text, %L ORDER BY t::text)) AS d FROM %s t', '|', c.oid::regclass),
                   false, true, '')))[1]::text AS digest
            FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace
           WHERE c.relkind = 'r' AND s.nspname IN ('evidence', 'institution')
           ORDER BY 1`);
        return rows;
      };
      const snapshot = async () => ({
        submitted: await outcome(
          `SELECT pg_temp.ask('ana', 'SELECT app.work_submitted({z1})::text') AS outcome`,
        ),
        tables: await tables(),
        docx: await bytes(`/works/${DOC}/export?format=docx`),
        evidence: await bytes(`/student/works/${DOC}/evidence-export`),
        origin: await bytes(`/works/${DOC}/origin-composition`),
      });

      const before = await snapshot();
      expect(before.submitted).toBe("true");
      const counted = new Map(before.tables.map((t) => [t.name, t.n]));
      expect(counted.get("evidence.segment")).toBeGreaterThan(0);
      // Other suites can leave committed rows in the shared CI database, so this
      // counts at least Ana's request; the comparison below is what proves T6.
      expect(counted.get("evidence.submission_request")).toBeGreaterThan(0);

      // S-5: after submission Ana still reads and writes her own notebook.
      const path = `/works/${DOC}/studio`;
      const first = await get(path, ana);
      expect(first.status).toBe(200);
      const empty = (await first.json()) as { revision: number; state: string; scope: string };
      expect(empty).toMatchObject({ revision: 0, state: "{}" });
      const saved = await write("PUT", path, ana, { ...empty, state: NOTE });
      expect(saved.status).toBe(200);
      expect(await saved.json()).toEqual({ ...empty, revision: 1, state: NOTE });
      expect((await write("PUT", path, ana, { ...empty, state: "{}" })).status).toBe(409);
      const media = JSON.stringify({ glas: "data:audio/webm;base64,GkXfo59C" });
      expect((await write("PUT", path, ana, { ...empty, revision: 1, state: media })).status).toBe(
        422,
      );
      expect((await get(`/works/doc-nema/studio`, ana)).status).toBe(404);

      // T2: the teacher, a classmate and another institution get the 404 of an unknown work.
      for (const name of ["vesna", "dora", "tomo"]) {
        const token = await tokenOf(name);
        expect((await get(path, token)).status, name).toBe(404);
        expect((await write("PUT", path, token, { ...empty, revision: 1 })).status, name).toBe(404);
      }

      // T6: nothing of the work changed with the notebook saved.
      const after = await snapshot();
      expect(after).toEqual(before);
      const notebooks = await db.query<{ revision: string; state: string }>(
        "SELECT revision::text, state FROM collaboration.student_studio",
      );
      expect(notebooks.rows).toEqual([{ revision: "1", state: NOTE }]);

      // T3 and T8: the teacher's own notebook stays apart, and Ana's download
      // carries her notebook only.
      const vesna = await tokenOf("vesna");
      const teacherPath = `/teacher/works/${DOC}/studio`;
      const theirs = (await (await get(teacherPath, vesna)).json()) as typeof empty;
      expect(theirs).toMatchObject({ revision: 0, state: "{}" });
      expect(
        (await write("PUT", teacherPath, vesna, { ...theirs, state: TEACHER_NOTE })).status,
      ).toBe(200);
      expect(await (await get(path, ana)).json()).toEqual({ ...empty, revision: 1, state: NOTE });
      const asked = await write("POST", "/profile/my-data-exports", ana, {});
      expect(asked.status).toBe(201);
      const { token } = (await asked.json()) as { token: string };
      const download = await fetch(`${base}/profile/my-data-export/${token}`);
      expect(download.status).toBe(200);
      const json = new TextDecoder().decode(
        unzipStored(new Uint8Array(await download.arrayBuffer())).get("moji-podaci.json"),
      );
      const z1 = (await db.query<{ id: string }>("SELECT pg_temp.id('z1')::text AS id")).rows[0]!
        .id;
      expect((JSON.parse(json) as { studioNotebooks: unknown }).studioNotebooks).toEqual([
        { documentId: DOC, assignmentId: z1, revision: 1, state: NOTE },
      ]);
      expect(json).not.toContain("treći izvor");
    } finally {
      await running.close();
    }
  } finally {
    await db.close();
  }
});
