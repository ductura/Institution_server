// NF-S-IZVOZ-SVE-SRV on a real database: the whole path of a person's own
// export of all works. Ana (fak-a) submitted Z1 and saved two versions of Z2
// without submitting; Dora submitted Z1 too. Ana asks through
// student.data-exports.post and gets the link once; a second request while it
// is open is 409; the worker's self pass builds the package and marks it ready
// (no delivery channel); the link hands the ZIP out once, then 410. The
// package holds both of Ana's works (the submitted text, and the last version
// of the other, never the first) and nothing of Dora; a link past its 24 hours
// is 410; a fourth own request within 24 hours is 429. All persons, texts and
// references are invented.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive } from "../../../test-support/database/index.ts";
import {
  LABELS,
  ORIGIN as RECEIPT_ORIGIN,
  unzipStored,
} from "../../../test-support/portable-record/index.ts";
import {
  createOwnStudentDataExportWorker,
  createStudentDataExports,
  createStudentDataExportWorker,
  type WithActor,
} from "../../database/index.ts";
import { runOwnStudentDataExportPass } from "../../downloads/index.ts";
import {
  createDatabases,
  createLayers,
  createStudentDataExportRoutes,
  startServer,
  studentDataExportStorage,
} from "../index.ts";
import { WORK_DOCX_LABELS } from "../work-export/index.ts";

const institution = readFileSync(
  new URL("../../../db/main/tests/fixtures/institution.inc", import.meta.url),
  "utf8",
);
const ORIGIN = "https://ductura.example.invalid";
const OWN = "/api/v1/student/data-exports";
const LIST = "/api/v1/institution/student-data-exports";
// Session tokens of institution.inc: one letter per person.
const ANA = "D";
const DORA = "E";
const TOMO = "J";

const SEED = `
CREATE TEMP TABLE due AS
SELECT (SELECT due_at FROM institution.assignment_version
         WHERE assignment_id = pg_temp.id('z1') AND version_no = 2) AS z1_due;
GRANT SELECT ON due TO PUBLIC;
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES
  ('p-ana-1', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana')),
  ('p-ana-2', pg_temp.id('fak_a'), pg_temp.id('z2'), pg_temp.id('ana')),
  ('p-dora-1', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
SELECT d.id, pg_temp.id('fak_a'), d.project, pg_temp.id(d.who), encode(sha256(convert_to(d.zero, 'UTF8')), 'hex')
  FROM (VALUES ('doc-ana-1', 'p-ana-1', 'ana', repeat('a', 64)), ('doc-ana-2', 'p-ana-2', 'ana', repeat('b', 64)),
               ('doc-dora-1', 'p-dora-1', 'dora', repeat('c', 64))) AS d (id, project, who, zero);
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
SELECT r.doc, pg_temp.id('fak_a'), r.revision, nullif(r.revision - 1, -1), pg_temp.id(r.who),
       encode(sha256(convert_to(r.body, 'UTF8')), 'hex')
  FROM (VALUES ('doc-ana-1', 0, 'ana', repeat('a', 64)), ('doc-ana-1', 1, 'ana', 'Izmišljeni predani tekst Ane.'),
               ('doc-ana-2', 0, 'ana', repeat('b', 64)), ('doc-ana-2', 1, 'ana', 'Izmišljena prva verzija Ane.'),
               ('doc-ana-2', 2, 'ana', 'Izmišljena zadnja verzija Ane.'),
               ('doc-dora-1', 0, 'dora', repeat('c', 64)), ('doc-dora-1', 1, 'dora', 'Izmišljeni predani tekst Dore.')
  ) AS r (doc, revision, who, body);
INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body, content_hash, created_at)
SELECT r.doc, pg_temp.id('fak_a'), r.revision, r.body, encode(sha256(convert_to(r.body, 'UTF8')), 'hex'), now()
  FROM (VALUES ('doc-ana-1', 1, 'Izmišljeni predani tekst Ane.'), ('doc-ana-2', 1, 'Izmišljena prva verzija Ane.'),
               ('doc-ana-2', 2, 'Izmišljena zadnja verzija Ane.'), ('doc-dora-1', 1, 'Izmišljeni predani tekst Dore.')
  ) AS r (doc, revision, body);
INSERT INTO evidence.submission_request (id, institution_id, assignment_id, assignment_version, project_id, document_id,
                                         principal_id, revision, content_hash, requested_at)
SELECT r.id::uuid, pg_temp.id('fak_a'), pg_temp.id('z1'), 2, r.project, r.doc, pg_temp.id(r.who), 1,
       encode(sha256(convert_to(r.body, 'UTF8')), 'hex'), due.z1_due - interval '1 day'
  FROM due, (VALUES ('00000000-0000-4000-8000-0000000005e1', 'p-ana-1', 'doc-ana-1', 'ana', 'Izmišljeni predani tekst Ane.'),
                    ('00000000-0000-4000-8000-0000000005e2', 'p-dora-1', 'doc-dora-1', 'dora', 'Izmišljeni predani tekst Dore.')
            ) AS r (id, project, doc, who, body);
INSERT INTO evidence.submission (submission_request_id, institution_id, principal_id, assignment_id, assignment_version,
                                 revision, artifact_hash, requested_at, due_at, recorded_at)
SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision, q.content_hash,
       q.requested_at, due.z1_due, q.requested_at + interval '2 seconds'
  FROM evidence.submission_request q, due WHERE q.id::text LIKE '00000000-0000-4000-8000-0000000005e%';
INSERT INTO evidence.submission_note (institution_id, assignment_id, student_id, text) VALUES
  (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'), 'Izmišljena napomena Ane.'),
  (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'), 'Izmišljena napomena Dore.');
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;
-- Tomo already asked three times within 24 hours (downloaded).
INSERT INTO app.student_data_export (institution_id, student_id, status, requested_by, requested_at,
                                     identity_check_ref, approved_at, job_ref, source, ready_at, expires_at,
                                     downloaded_at)
SELECT pg_temp.id('fak_b'), pg_temp.id('tomo'), 'downloaded', pg_temp.id('tomo'), now() - a, 'aai', now() - a, 'self',
       'self', now() - a, now() - a + interval '24 hours', now() - a
  FROM unnest(ARRAY[interval '1 hour', interval '2 hours', interval '3 hours']) a;
`;

it("asks, prepares and hands out a person's package of all their works once", async () => {
  const db = await createTestDatabase("main", { authority: true });
  const directory = await mkdtemp(join(tmpdir(), "izvoz-svih-radova-"));
  try {
    await db.exec(institution);
    await db.exec(SEED);
    const as =
      (role: string): WithActor =>
      (token, run) =>
        exclusive(db, async () => {
          await db.query("SELECT set_config('app.session_token', $1, true)", [token ?? ""]);
          await db.exec(`SET LOCAL ROLE ${role}`);
          try {
            return await run({
              async query<Row>(text: string, values?: readonly unknown[]) {
                const { rows: found } = await db.query<Row>(text, [...(values ?? [])]);
                return { rows: found, rowCount: found.length };
              },
            });
          } finally {
            await db.exec("RESET ROLE");
          }
        });
    const storage = studentDataExportStorage(directory);
    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      layers: createLayers({ expectedOrigin: ORIGIN }),
      databases: createDatabases(),
      routes: createStudentDataExportRoutes({
        exports: createStudentDataExports(as("ductus_app")),
        storage,
        recordActivity: async () => undefined,
      }),
    });
    const workerDb = {
      query: (text: string, values?: unknown[]) =>
        exclusive(db, async () => {
          await db.exec("SET LOCAL ROLE ductus_worker");
          try {
            return await db.query(text, values ?? []);
          } finally {
            await db.exec("RESET ROLE");
          }
        }),
    } as never;
    const reads = createStudentDataExportWorker(workerDb);
    const pass = () =>
      runOwnStudentDataExportPass({
        exports: { contents: reads.contents, ...createOwnStudentDataExportWorker(workerDb) },
        storage,
        options: {
          origin: RECEIPT_ORIGIN,
          receiptLabels: LABELS,
          docxLabels: WORK_DOCX_LABELS,
          convertPdf: null,
          readme: "Izmišljena obavijest paketa.",
          citationsNotPrinted: "Izmišljena oznaka o navodima.",
        },
      });
    try {
      const call = async (actor: string, method: string, path: string, body?: unknown) => {
        const got = await fetch(`http://127.0.0.1:${server.port}${path}`, {
          method,
          headers: {
            cookie: `__Host-ductus_session=${actor.repeat(43)}`,
            ...(method === "POST"
              ? {
                  origin: ORIGIN,
                  "sec-fetch-site": "same-origin",
                  "content-type": "application/json",
                }
              : {}),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        return { status: got.status, body: (await got.json()) as Record<string, unknown> };
      };

      // Ana asks and gets the link once; the database keeps only its hash.
      const made = await call(ANA, "POST", OWN, {});
      expect(made.status).toBe(201);
      const exportId = made.body.exportId as string;
      const token = made.body.token as string;
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const stored = await db.query<{ source: string; status: string; hash: Buffer }>(
        "SELECT source, status, self_token_hash AS hash FROM app.student_data_export WHERE id = $1",
        [exportId],
      );
      expect(stored.rows[0]!.source).toBe("self");
      expect(stored.rows[0]!.status).toBe("approved");
      expect(stored.rows[0]!.hash.equals(createHash("sha256").update(token, "utf8").digest())).toBe(
        true,
      );
      const second = await call(ANA, "POST", OWN, {});
      expect(second.status).toBe(409);
      expect(second.body.reason).toBe("own_export_already_open");
      // Tomo asked three times within 24 hours.
      const limited = await call(TOMO, "POST", OWN, {});
      expect(limited.status).toBe(429);
      expect(limited.body.reason).toBe("own_export_daily_limit");

      // Not ready yet: the link is not usable before the package exists.
      expect(
        (await fetch(`http://127.0.0.1:${server.port}/api/v1/student/data-export/${token}`)).status,
      ).toBe(410);

      // The worker's self pass, without any delivery channel.
      // At least Ana's (a database another run left behind may hold more); none fails.
      const prepared = await pass();
      expect(prepared.failures).toEqual([]);
      expect(prepared.ready).toBeGreaterThanOrEqual(1);
      // Prepared once: the next pass finds nothing left to prepare.
      expect(await pass()).toEqual({ ready: 0, failures: [] });
      expect((await call(ANA, "GET", LIST)).body.exports).toEqual([
        {
          exportId,
          state: "ready",
          requestedAt: expect.any(String),
          expiresAt: expect.any(String),
        },
      ]);
      // Dora sees nothing of Ana's export.
      expect((await call(DORA, "GET", LIST)).body).toEqual({ exports: [] });

      const link = `http://127.0.0.1:${server.port}/api/v1/student/data-export/${token}`;
      const first = await fetch(link);
      expect(first.status).toBe(200);
      const zip = new Uint8Array(await first.arrayBuffer());
      expect((await fetch(link)).status).toBe(410);

      const files = unzipStored(zip);
      const names = [...files.keys()];
      expect(names).toContain("manifest.json");
      expect(names).toContain("radovi/001/rad.json");
      expect(names).toContain("radovi/002/rad.json");
      const text = (name: string) => Buffer.from(files.get(name)!).toString("utf8");
      const all = names.map(text).join("\n");
      expect(all).toContain("Izmišljeni predani tekst Ane.");
      expect(all).toContain("Izmišljena zadnja verzija Ane.");
      expect(all).toContain("Izmišljena napomena Ane.");
      // Never an earlier version, never anyone else.
      expect(all).not.toContain("prva verzija");
      expect(all).not.toContain("Dore");
      expect(all).not.toContain("doc-dora-1");
      const manifest = JSON.parse(text("manifest.json")) as {
        works: { workId: string; submissions: { submissionId: string; gaps: string[] }[] }[];
      };
      expect(manifest.works.map((w) => w.workId).sort()).toEqual(["doc-ana-1", "doc-ana-2"]);
      const submitted = manifest.works.find((w) => w.workId === "doc-ana-1")!;
      expect(submitted.submissions).toHaveLength(1);
      // The receipt still waits for its signature in this fixture: no portable record yet, said so.
      expect(submitted.submissions[0]!.gaps).toContain("receipt_pending");

      // Downloaded: Ana may ask again; a link past its 24 hours is 410.
      const again = await call(ANA, "POST", OWN, {});
      expect(again.status).toBe(201);
      expect(await pass()).toEqual({ ready: 1, failures: [] });
      await db.exec(`
        SET LOCAL session_replication_role = replica;
        UPDATE app.student_data_export SET ready_at = now() - interval '25 hours',
               expires_at = now() - interval '1 hour'
         WHERE id = '${again.body.exportId as string}';
        SET LOCAL session_replication_role = origin;
      `);
      const late = await fetch(
        `http://127.0.0.1:${server.port}/api/v1/student/data-export/${again.body.token as string}`,
      );
      expect(late.status).toBe(410);
      // Dora cannot use Ana's link from the first export either, nor make one up.
      expect(
        (
          await fetch(
            `http://127.0.0.1:${server.port}/api/v1/student/data-export/${"A".repeat(43)}`,
          )
        ).status,
      ).toBe(410);
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
    await rm(directory, { recursive: true, force: true });
  }
});
