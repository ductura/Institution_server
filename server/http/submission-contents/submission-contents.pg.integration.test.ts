// TEH-54: both submission-contents routes on a real server over the real
// database (migration 20270101001000): a submission with two attachments names
// both, each with its version and hash, to its student and to the teacher;
// everyone else reads 404 (C-23). Only the invented people and assignments of
// db/main/tests are used; every file and hash is invented.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { getDocumentProxy } from "unpdf";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import {
  createSubmissionContentsPort,
  createSubmissionTitlesPort,
  type WithActor,
} from "../../database/index.ts";

import {
  createDatabases,
  createLayers,
  createReceiptPdfRoutesFor,
  type Running,
  startServer,
} from "../index.ts";
import { createSubmissionContentsRoutes } from "./index.ts";

const fixture = (name: string) =>
  readFileSync(new URL(`../../../db/main/tests/fixtures/${name}`, import.meta.url), "utf8");
const institution = fixture("institution.inc");
const evidence = fixture("evidence-acceptance.inc").replace(/^\\ir institution\.inc\r?\n/mu, "");
const ORIGIN = "https://ductura.example.invalid";
const Z1 = "00000000-0000-4000-8000-0000000000a1";
const Z3 = "00000000-0000-4000-8000-0000000000a3";
const TABLE = "4".repeat(64);
const FORM = "5".repeat(64);

/** The one submission of Ana's work; the database may hold rows of other suites. */
const SUBMISSION = `SELECT s.id::text AS id FROM evidence.submission s
  JOIN evidence.submission_request r ON r.id = s.submission_request_id WHERE r.document_id = 'doc-a'`;

let db: TestDatabase;
let server: Running | undefined;
let base = "";

// Fixture writes and reads share the rollback-only test transaction.
const withActor: WithActor = async (token, run) => {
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
};

/** One statement of the web role with the person's session; its single value. */
const ask = async (person: string, sql: string): Promise<string | null> =>
  (await db.query<{ value: string | null }>("SELECT pg_temp.ask($1, $2) AS value", [person, sql]))
    .rows[0]!.value;

beforeEach(async () => {
  db = await createTestDatabase("main", { authority: true });
  await db.exec(institution);
  await db.exec(evidence);
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: [
      ...createSubmissionContentsRoutes(createSubmissionContentsPort(withActor)),
      ...createReceiptPdfRoutesFor({ withActor }, ORIGIN),
    ],
  });
  base = `http://127.0.0.1:${server.port}/api/v1`;
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  await db.close();
});

/** Ana's work with a data set and a questionnaire, submitted and recorded. */
async function submitWithTwoAttachments(): Promise<void> {
  for (const [kind, name, sha] of [
    ["dataset", "anketa.csv", TABLE],
    ["questionnaire", "upitnik.csv", FORM],
  ] as const) {
    const added = await ask(
      "ana",
      `SELECT created::text FROM institution.add_research_attachment({z1}, '${kind}', '${name}',
         'text/csv', 2048, '${sha}', 'prilozi/${sha.slice(0, 8)}', 'Izmišljeno istraživanje',
         ARRAY['Horvat, A.'], 2026, NULL, NULL, NULL, true)`,
    );
    expect(added).toBe("true");
  }
  const { rows } = await db.query<{ outcome: string }>(
    `SELECT pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a', 64),
       '{"schemaVersion":5,"content":[]}', repeat('b', 64)) AS outcome`,
  );
  expect(rows[0]!.outcome).toBe("reserved");
  expect(await ask("ana", "SELECT outcome FROM app.request_submission('doc-a', 1)")).toBe(
    "requested",
  );
  const request = await db.query<{ id: string; content_hash: string }>(
    "SELECT id::text AS id, content_hash FROM evidence.submission_request WHERE document_id = 'doc-a'",
  );
  const { id, content_hash: hash } = request.rows[0]!;
  expect(await ask("ana", `SELECT outcome FROM app.record_submission('${id}', '${hash}')`)).toBe(
    "recorded",
  );
}

/** The invented signature of the receipt of the only submission. */
async function signReceipt(): Promise<void> {
  await db.exec(`
    INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
    VALUES (pg_temp.id('ana'), pg_temp.id('fak_a'), 'Ana', 'Horvat');
    SET LOCAL ROLE ductus_evidence;
    INSERT INTO evidence.signing_key
      (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
    VALUES ('key-a', '1', '00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'receipt', 'Ed25519',
      'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('11', 32), 'hex'), 'base64'), '='), '+/', '-_'),
      date_trunc('minute', now()) - interval '1 day');
    RESET ROLE;
  `);
  const { rows } = await db.query<{ id: string }>(SUBMISSION);
  const issuance = await ask(
    "ana",
    `SELECT issuance_id::text FROM app.prepare_submission_receipt('${rows[0]!.id}', 'key-a', '1')`,
  );
  await db.query("INSERT INTO ref VALUES ('issuance', $1)", [issuance]);
  expect(
    await ask(
      "ana",
      `SELECT outcome FROM app.attach_submission_receipt({issuance},
         (SELECT payload_digest_sha256 FROM evidence.submission_receipt_issuance WHERE id = {issuance}),
         jsonb_build_object('algorithm', 'Ed25519', 'keyId', 'key-a', 'keyVersion', '1',
           'signatureEncoding', 'raw', 'signatureBase64Url', repeat('A', 86)))`,
    ),
  ).toBe("attached");
}

/** Ana's work under this title. */
const retitle = (title: string) =>
  db.query(
    `INSERT INTO institution.work_profile (institution_id, assignment_id, student_id, title)
     VALUES (pg_temp.id('fak_a'), $1, pg_temp.id('ana'), $2)
     ON CONFLICT (assignment_id, student_id) DO UPDATE SET title = EXCLUDED.title`,
    [Z1, title],
  );
const assignmentTitle = async () =>
  (
    await db.query<{ title: string }>(
      `SELECT title FROM institution.assignment_version WHERE assignment_id = $1
       ORDER BY version_no DESC LIMIT 1`,
      [Z1],
    )
  ).rows[0]!.title;

const idOf = async (person: string) =>
  (await db.query<{ id: string }>("SELECT pg_temp.id($1)::text AS id", [person])).rows[0]!.id;

async function get(person: string, path: string) {
  const { rows } = await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [
    person,
  ]);
  const res = await fetch(`${base}${path}`, {
    headers: { cookie: `__Host-ductus_session=${rows[0]!.token}` },
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}
const own = (person: string, assignment = Z1) =>
  get(person, `/student/assignments/${assignment}/submission-contents`);
const ofStudent = (person: string, student: string, assignment = Z1) =>
  get(person, `/teacher/assignments/${assignment}/students/${student}/submission-contents`);

const LIST_SHA256 = createHash("sha256")
  .update(`dataset\t1\t${TABLE}\nquestionnaire\t1\t${FORM}\n`)
  .digest("hex");
const submitted = (names: readonly [string | null, string | null]) => ({
  status: 200,
  body: {
    submissions: [
      {
        attempt: 1,
        revision: 1,
        contents: {
          elements: [
            { kind: "dataset", name: names[0], version: 1, sha256: TABLE },
            { kind: "questionnaire", name: names[1], version: 1, sha256: FORM },
          ],
          listSha256: LIST_SHA256,
        },
      },
    ],
  },
});

describe("what a submission was made of, over the real database", () => {
  it("a submission with two attachments names both with version and hash, to both", async () => {
    expect((await own("ana")).body).toEqual({ submissions: [] });
    await submitWithTwoAttachments();
    const expected = submitted(["anketa.csv", "upitnik.csv"]);
    expect(await own("ana")).toEqual(expected);
    expect(await ofStudent("vesna", await idOf("ana"))).toEqual(expected);
    expect((await own("dora")).body).toEqual({ submissions: [] });
  });

  it("the receipt of a submission with two attachments lists both with version and hash", async () => {
    await submitWithTwoAttachments();
    await signReceipt();
    const paths = [
      ["ana", `/student/assignments/${Z1}/submission/pdf`],
      ["vesna", `/teacher/assignments/${Z1}/submissions/${await idOf("ana")}/pdf`],
    ] as const;
    for (const [person, path] of paths) {
      const { status, body } = await get(person, path);
      expect([person, status]).toEqual([person, 200]);
      const pdf = await getDocumentProxy(
        Uint8Array.from(Buffer.from(body.pdfBase64 as string, "base64")),
      );
      const content = await (await pdf.getPage(2)).getTextContent();
      const lines = content.items.flatMap((item) => ("str" in item ? [item.str] : []));
      expect(lines.filter((line) => line.trim() !== "").slice(2)).toEqual([
        LIST_SHA256,
        "Podaci: anketa.csv",
        "Verzija 1",
        `SHA-256 ${TABLE}`,
        "Upitnik: upitnik.csv",
        "Verzija 1",
        `SHA-256 ${FORM}`,
      ]);
    }
  });

  it("the receipt names the work and the assignment as they were at the click, to both", async () => {
    await retitle("Ustavni sud u tranziciji");
    await submitWithTwoAttachments();
    await signReceipt();
    await retitle("Preimenovan rad");
    for (const [person, path] of [
      ["ana", `/student/assignments/${Z1}/submission/pdf`],
      ["vesna", `/teacher/assignments/${Z1}/submissions/${await idOf("ana")}/pdf`],
    ] as const) {
      const { body } = await get(person, path);
      const pdf = await getDocumentProxy(
        Uint8Array.from(Buffer.from(body.pdfBase64 as string, "base64")),
      );
      const content = await (await pdf.getPage(1)).getTextContent();
      const lines = content.items.flatMap((item) => ("str" in item ? [item.str] : []));
      expect(lines).toContain("Ustavni sud u tranziciji");
      expect(lines).toContain(await assignmentTitle());
      expect(lines.join("\n")).not.toMatch(/Preimenovan|Horvat/u);
    }
  });

  it("gives the titles of exactly the asked submission, without the work's while names are hidden", async () => {
    await ask("vesna", "SELECT collaboration.set_anonymous_grading({z1}, true)::text");
    await retitle("Rad Ane Horvat");
    await submitWithTwoAttachments();
    const port = createSubmissionTitlesPort(withActor);
    const id = (await db.query<{ id: string }>(SUBMISSION)).rows[0]!.id;
    const token = async (person: string) =>
      (await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [person]))
        .rows[0]!.token;
    const ana = await idOf("ana");
    const ref = await ask(
      "vesna",
      `SELECT shown_id::text FROM collaboration.shown_student_refs({z1}, ARRAY['${ana}']::uuid[])`,
    );
    const title = await assignmentTitle();
    expect(await port.titlesOf(await token("ana"), Z1, id)).toEqual({
      assignmentTitle: title,
      workTitle: "Rad Ane Horvat",
    });
    expect(await port.titlesOf(await token("vesna"), Z1, id, ref!)).toEqual({
      assignmentTitle: title,
      workTitle: null,
    });
    expect(await port.titlesOf(await token("vesna"), Z1, id, ana)).toBeNull();
    expect(await port.titlesOf(await token("ana"), Z1, Z1)).toBeNull();
    expect(await port.titlesOf(await token("dora"), Z1, id)).toBeNull();
    expect(await port.titlesOf(await token("dora"), Z1, id, ana)).toBeNull();
    await expect(port.titlesOf("x".repeat(43), Z1, id)).rejects.toThrow("unauthorized");
  });

  it("gives the receipt the list of exactly the asked submission, and never of a refused read", async () => {
    await submitWithTwoAttachments();
    const port = createSubmissionContentsPort(withActor);
    const id = (await db.query<{ id: string }>(SUBMISSION)).rows[0]!.id;
    const token = async (person: string) =>
      (await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [person]))
        .rows[0]!.token;
    const ana = await idOf("ana");
    const list = [
      { kind: "dataset", name: "anketa.csv", version: 1, sha256: TABLE },
      { kind: "questionnaire", name: "upitnik.csv", version: 1, sha256: FORM },
    ];
    expect(await port.elementsOf(await token("ana"), Z1, id)).toEqual(list);
    expect(await port.elementsOf(await token("vesna"), Z1, id, ana)).toEqual(list);
    expect(await port.elementsOf(await token("ana"), Z1, Z1)).toBeNull();
    expect(await port.elementsOf(await token("dora"), Z1, id)).toBeNull();
    expect(await port.elementsOf(await token("dora"), Z1, id, ana)).toBeNull();
    await expect(port.elementsOf("x".repeat(43), Z1, id)).rejects.toThrow("unauthorized");
  });

  it("while names are hidden the teacher reads the same list without file names", async () => {
    await ask("vesna", "SELECT collaboration.set_anonymous_grading({z1}, true)::text");
    await submitWithTwoAttachments();
    const ana = await idOf("ana");
    const ref = await ask(
      "vesna",
      `SELECT shown_id::text FROM collaboration.shown_student_refs({z1}, ARRAY['${ana}']::uuid[])`,
    );
    expect(ref).not.toBe(ana);
    expect(await ofStudent("vesna", ref!)).toEqual(submitted([null, null]));
    expect((await ofStudent("vesna", ana)).status).toBe(404);
    expect(await own("ana")).toEqual(submitted(["anketa.csv", "upitnik.csv"]));
  });

  it("everyone else reads 404", async () => {
    await submitWithTwoAttachments();
    const ana = await idOf("ana");
    for (const person of ["marko", "petra", "iva", "ana", "dora", "tomo"]) {
      const got = await ofStudent(person, ana);
      expect([person, got.status, got.body.code]).toEqual([person, 404, "not_found"]);
    }
    for (const person of ["tomo", "boris", "vesna"]) {
      expect([person, (await own(person)).status]).toEqual([person, 404]);
    }
    expect((await own("ana", Z3)).status).toBe(404);
    expect((await ofStudent("vesna", ana, Z3)).status).toBe(404);
    expect((await ofStudent("vesna", await idOf("tomo"))).status).toBe(404);
  });
});
