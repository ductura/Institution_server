import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { IMPORT_READ_LIMITS } from "../../server/contracts/index.ts";
import { createWithActor } from "../../server/database/index.ts";
import { prepareDocxImportV4 } from "../../server/import/index.ts";
import {
  createDatabases,
  createLayers,
  createWorkSourceBibliographyRoutesFor,
  createWorkSourceRoutesFor,
  startServer,
  type Running,
} from "../../server/http/index.ts";

// SRV-LIT-UVOZ-ATOM (Daniel O2, 11. 12. 2026, variant C; synthetic regression proposal Ductus
// c.7634058906): the import of a reference manager's file decides and saves each entry in one
// transaction under the lock save_work_source already takes on the student's list of the work. Two
// sessions of the same student (so the queue of one process does not order them), the actual route
// and adapter over the local app login, and real transactions that commit. A mock of the lock is
// no evidence: the deterministic cases hold an own save_work_source transaction open and see the
// import wait on the lock in pg_stat_activity. Every institution, person, course, assignment, token
// and source is random and synthetic.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
const APP_URL = process.env.APP_DATABASE_URL ?? "";
const ORIGIN = "https://ductura.example.invalid";

const suffix = randomBytes(4).toString("hex");
const institution = randomUUID();
const teacher = randomUUID();
const student = randomUUID();
const course = randomUUID();
let assignment = "";
const assignments: string[] = [];
const tokens = [randomBytes(32).toString("base64url"), randomBytes(32).toString("base64url")];

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 2 });
const app = new pg.Pool({ connectionString: APP_URL, max: 6 });
let running: Running | undefined;

type Source = { id: string; doi: string | null; record: { title: string } };
type Answer = {
  imported: Source[];
  duplicates: { index: number; of: string; by: "doi" | "title" }[];
  rejected: { index: number; reason: string }[];
};

const TITLE = "Izmišljena bibliografska studija";
const DOI = "10.9999/synthetic.42";
const ris = (title: string, doi?: string) =>
  [
    "TY  - BOOK",
    "AU  - Izmišljeni, Autor",
    `TI  - ${title}`,
    "PY  - 2020",
    "PB  - Naklada",
    "CY  - Grad",
    ...(doi === undefined ? [] : [`DO  - ${doi}`]),
    "ER  - ",
  ].join("\n");
const bibtex = (title: string) =>
  `@book{synthetic, author={Izmišljeni, Autor}, title={${title}}, year={2020}, publisher={Naklada}, address={Grad}}`;

async function importFile(
  session: number,
  format: string,
  text: string,
  route: "bibliography" | "bibliography-entries" = "bibliography",
): Promise<Answer> {
  const answer = await fetch(
    `http://127.0.0.1:${running!.port}/api/v1/student/assignments/${assignment}/${route}`,
    {
      method: "POST",
      headers: {
        cookie: `__Host-ductus_session=${tokens[session]}`,
        origin: ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({ format, text }),
    },
  );
  expect(answer.status).toBe(200);
  return (await answer.json()) as Answer;
}

const listed = async () =>
  (
    await admin.query<{ id: string; doi: string | null; title: string }>(
      `SELECT id, doi, record->>'title' AS title FROM institution.work_source
        WHERE assignment_id = $1 AND student_id = $2 ORDER BY created_at, id`,
      [assignment, student],
    )
  ).rows;

/** Opens a READ COMMITTED app transaction as the student that saves `title` and stays open. */
async function holdSave(
  title: string,
  doi: string | null,
): Promise<{ id: string; client: pg.PoolClient }> {
  const client = await app.connect();
  const id = randomUUID();
  await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
  await client.query("SELECT pg_catalog.set_config('app.session_token', $1, true)", [tokens[1]]);
  await client.query(
    "SELECT id FROM institution.save_work_source($1::uuid, $2::jsonb, $3::text, NULL, false)",
    [
      assignment,
      JSON.stringify({
        id,
        type: "book",
        title,
        year: 2020,
        authors: [{ kind: "person", family: "Izmišljeni", given: "Autor" }],
        place: "Grad",
        publisher: "Naklada",
      }),
      doi,
    ],
  );
  return { id, client };
}

/** Waits until a backend of the app login waits on the lock of the import; fails after 10 s. */
async function waitForImportOnLock(): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const { rows } = await admin.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_catalog.pg_stat_activity
        WHERE wait_event_type = 'Lock' AND wait_event = 'advisory'
          AND query LIKE '%hashtextextended(''work_source:''%'`,
    );
    if ((rows[0]?.n ?? 0) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("the import never waited on the lock of the work's list");
}

beforeAll(async () => {
  await admin.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
    institution,
    `it-lit-${suffix}`,
  ]);
  for (const [id, name] of [
    [teacher, "nastavnik"],
    [student, "student"],
  ] as const)
    await admin.query(
      `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        id,
        institution,
        `https://issuer-${suffix}.test`,
        `sub-${name}`,
        `${name}@it-lit-${suffix}.example`,
      ],
    );
  for (const token of tokens)
    await admin.query(
      `INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
       VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now() + interval '1 hour')`,
      [token, student, institution],
    );
  await admin.query(
    `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
     VALUES ($1, $2, 'Kolegij (test)', '2026/2027', 'partially_allowed', $3)`,
    [course, institution, teacher],
  );
  await admin.query(
    `INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
     VALUES ($1, $2, $3, 'student')`,
    [course, institution, student],
  );
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: [
      ...createWorkSourceBibliographyRoutesFor({ withActor: createWithActor(app) }),
      ...createWorkSourceRoutesFor({ withActor: createWithActor(app) }),
    ],
  });
});

// Each case on a fresh assignment of the same course, so its list starts empty.
beforeEach(async () => {
  assignment = randomUUID();
  assignments.push(assignment);
  await admin.query("BEGIN");
  await admin.query(
    `INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
     VALUES ($1, $2, $3, 1, $4)`,
    [assignment, course, institution, teacher],
  );
  await admin.query(
    `INSERT INTO institution.assignment_version (
       assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
       evidence_profile, import_allowed, created_by, institution_id, work_language
     ) VALUES ($1, 1, 'Z', 'Upute za izmišljeni zadatak.', 'essay', now(), now() + interval '30 days',
               'partially_allowed', '{proofreading}', 'extended', true, $2, $3, 'hr')`,
    [assignment, teacher, institution],
  );
  await admin.query("COMMIT");
});

afterAll(async () => {
  try {
    await running?.close();
    await admin.query("BEGIN");
    await admin.query("SET LOCAL session_replication_role = replica");
    for (const table of [
      "institution.work_source",
      "institution.assignment_version",
      "institution.assignment",
      "institution.course_member",
      "institution.course",
      "identity.session",
      "identity.user_account",
    ])
      await admin.query(`DELETE FROM ${table} WHERE institution_id = $1`, [institution]);
    await admin.query("DELETE FROM identity.institution WHERE id = $1", [institution]);
    await admin.query("COMMIT");
  } finally {
    await app.end();
    await admin.end();
  }
});

describe("the sources of an imported DOCX (ED-POB-34-SRV)", () => {
  it("are saved once, also when the file is read and its sources are sent again", async () => {
    const { vectors } = JSON.parse(
      readFileSync(
        new URL(
          "../../server/contracts/vectors/work.imports.review-cited.post.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ) as { vectors: { request: { body: { fileBase64: string } } }[] };
    const { request } = vectors[0]!;
    const readAndSave = async () => {
      const read = prepareDocxImportV4({
        bytes: new Uint8Array(Buffer.from(request.body.fileBase64, "base64")),
        documentId: assignment,
        fileName: null,
        limits: IMPORT_READ_LIMITS,
        withLists: true,
        full: true,
        cited: true,
      });
      if (!read.ok) throw new Error(read.code);
      const { sources } = read.preview.content;
      for (const record of sources) {
        const answer = await fetch(
          `http://127.0.0.1:${running!.port}/api/v1/student/assignments/${assignment}/source-records/${record.id}`,
          {
            method: "PUT",
            headers: {
              cookie: `__Host-ductus_session=${tokens[0]}`,
              origin: ORIGIN,
              "content-type": "application/json",
            },
            body: JSON.stringify({ record }),
          },
        );
        expect(answer.status).toBe(200);
      }
      return sources.map(({ id }) => id);
    };
    const ids = await readAndSave();
    expect(ids).toHaveLength(2);
    expect(await readAndSave()).toEqual(ids);
    expect((await listed()).map(({ id }) => id).sort()).toEqual([...ids].sort());
  });
});

describe("atomic bibliography import over real transactions", () => {
  it("two simultaneous uploads from two sessions converge on one persisted source", async () => {
    const results = await Promise.all([
      importFile(0, "ris", ris(TITLE, DOI)),
      importFile(1, "ris", ris(TITLE, DOI)),
    ]);
    const rows = await listed();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.doi).toBe(DOI);
    expect(results.flatMap((r) => r.imported).map((r) => r.id)).toEqual([rows[0]?.id]);
    expect(results.flatMap((r) => r.duplicates)).toEqual([
      { index: 0, of: rows[0]?.id, by: "doi" },
    ]);
    expect(results.flatMap((r) => r.rejected)).toEqual([]);
  });

  it("an import that comes while another save of the list is open waits for it, then finds its source", async () => {
    const holder = await holdSave(TITLE, DOI);
    try {
      const pending = importFile(0, "ris", ris(`${TITLE}!`, DOI.toUpperCase()));
      await waitForImportOnLock();
      await holder.client.query("COMMIT");
      const answer = await pending;
      expect(answer).toEqual({
        imported: [],
        duplicates: [{ index: 0, of: holder.id, by: "doi" }],
        rejected: [],
      });
      expect((await listed()).map((r) => r.id)).toEqual([holder.id]);
    } finally {
      await holder.client.query("ROLLBACK").catch(() => undefined);
      holder.client.release();
    }
  });

  it("equivalent sources in different formats point to the same durable source", async () => {
    const first = await importFile(0, "ris", ris(TITLE));
    const second = await importFile(1, "bibtex", bibtex("IZMISLJENA BIBLIOGRAFSKA STUDIJA!"));
    const rows = await listed();
    expect(first.imported).toHaveLength(1);
    expect(rows).toHaveLength(1);
    expect(second.imported).toEqual([]);
    expect(second.duplicates).toEqual([{ index: 0, of: first.imported[0]?.id, by: "title" }]);
    expect(rows[0]).toMatchObject({ id: first.imported[0]?.id, title: TITLE });
  });

  // ED-FAK-04-SRV: the import to the list of all types keeps to the same lock and list.
  it("two simultaneous uploads through the two routes converge on one persisted source", async () => {
    const results = await Promise.all([
      importFile(0, "ris", ris(TITLE, DOI)),
      importFile(1, "ris", ris(TITLE, DOI), "bibliography-entries"),
    ]);
    const rows = await listed();
    expect(rows).toHaveLength(1);
    expect(results.flatMap((r) => r.imported).map((r) => r.id)).toEqual([rows[0]?.id]);
    expect(results.flatMap((r) => r.duplicates)).toEqual([
      { index: 0, of: rows[0]?.id, by: "doi" },
    ]);
  });

  describe("capacity is authoritative at commit, with no phantom import", () => {
    beforeEach(async () => {
      // 499 distinct, valid, synthetic sources of the student, none like the ones imported below.
      await admin.query(
        `INSERT INTO institution.work_source (institution_id, assignment_id, student_id, id, record, added_by, created_at)
         SELECT $1, $2, $3, s.id,
                jsonb_build_object('id', s.id, 'type', 'book', 'title', 'Izmišljeni postojeći ' || s.n,
                                   'year', 2019, 'place', 'Grad', 'publisher', 'Naklada',
                                   'authors', jsonb_build_array(jsonb_build_object(
                                     'kind', 'person', 'family', 'Postojeći', 'given', 'Autor'))),
                $3, now() - interval '1 day' + s.n * interval '1 second'
           FROM (SELECT n, gen_random_uuid() AS id FROM generate_series(1, 499) AS n) AS s`,
        [institution, assignment, student],
      );
    });

    it("two simultaneous uploads for the last place: one is saved, the other is list_full", async () => {
      const results = await Promise.all([
        importFile(0, "ris", ris("Izmišljeni završni izvor A", "10.9999/synthetic.a")),
        importFile(1, "ris", ris("Izmišljeni završni izvor B", "10.9999/synthetic.b")),
      ]);
      const rows = await listed();
      expect(rows).toHaveLength(500);
      const imported = results.flatMap((r) => r.imported);
      expect(imported).toHaveLength(1);
      expect(rows.some((r) => r.id === imported[0]?.id)).toBe(true);
      expect(results.flatMap((r) => r.duplicates)).toEqual([]);
      expect(results.flatMap((r) => r.rejected)).toEqual([{ index: 0, reason: "list_full" }]);
    });

    it("an import that waits on an open save of the 500th source answers list_full once it commits", async () => {
      const holder = await holdSave("Izmišljeni završni izvor A", "10.9999/synthetic.a");
      try {
        const pending = importFile(
          0,
          "ris",
          ris("Izmišljeni završni izvor B", "10.9999/synthetic.b"),
        );
        await waitForImportOnLock();
        await holder.client.query("COMMIT");
        expect(await pending).toEqual({
          imported: [],
          duplicates: [],
          rejected: [{ index: 0, reason: "list_full" }],
        });
        const rows = await listed();
        expect(rows).toHaveLength(500);
        expect(rows.some((r) => r.id === holder.id)).toBe(true);
      } finally {
        await holder.client.query("ROLLBACK").catch(() => undefined);
        holder.client.release();
      }
    });
  });
});
