// SRV-PRILOZI-ISTR: the research attachment routes as mounted (the real
// service and port) over the migrated database and a temporary store. The
// student uploads, describes and lists; the teacher of the course reads; a
// student of the same course and a teacher of another institution get 404;
// the bytes are checked against the file type; a live submission fixes the
// package and the student gets 409. Fixture people only
// (db/main/tests/fixtures/institution.inc, evidence-acceptance.inc); the
// files, titles and authors are invented.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { strToU8, zipSync } from "fflate";
import { afterEach, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { attachmentStorage } from "../attachments/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createResearchAttachmentRoutes } from "./index.ts";
import { createResearchAttachmentService } from "./service.ts";

const fixture = (name: string) =>
  readFileSync(new URL(`../../../db/main/tests/fixtures/${name}`, import.meta.url), "utf8");
const ORIGIN = "https://ductura.example.invalid";
const Z1 = "00000000-0000-4000-8000-0000000000a1";
const ANA_ID = "00000000-0000-4000-8000-000000000104";
const TOKENS = { vesna: "A", marko: "B", ana: "D", dora: "E", petra: "I" } as const;
const token = (who: keyof typeof TOKENS) => TOKENS[who].repeat(43);
const CSV = Buffer.from("odgovor;broj\nda;12\nne;7\n", "utf8");
const DESCRIPTION = {
  title: "  Izmišljena anketa o čitanju  ",
  authors: ["Horvat, A.", "Babić, D."],
  year: 2026,
  versionLabel: "1.0",
  description: null,
  license: "CC BY 4.0",
  includeInSubmission: true,
};

let running: Running | undefined;
let db: TestDatabase | undefined;
let directory: string | undefined;

afterEach(async () => {
  await running?.close();
  await db?.close();
  if (directory !== undefined) await rm(directory, { recursive: true, force: true });
  running = db = directory = undefined;
});

async function start() {
  db = await createTestDatabase("main", { authority: true });
  const base = db;
  await base.exec(fixture("institution.inc"));
  await base.exec(fixture("evidence-acceptance.inc").replace(/^\\ir .*$/mu, ""));
  const withActor: WithActor = async (sessionToken, run) => {
    await base.query("SELECT set_config('app.session_token', $1, true)", [sessionToken]);
    await base.exec("SET LOCAL ROLE ductus_app");
    try {
      return await run({
        async query<Row>(text: string, values?: readonly unknown[]) {
          const { rows } = await base.query<Row>(text, [...(values ?? [])]);
          return { rows, rowCount: rows.length };
        },
      });
    } finally {
      await base.exec("RESET ROLE");
    }
  };
  directory = await mkdtemp(join(tmpdir(), "ductura-research-"));
  const env: NodeJS.ProcessEnv = {};
  env.DUCTURA_ATTACHMENT_DIRECTORY = directory;
  const storage = attachmentStorage(env, directory);
  const known = new Set(Object.values(TOKENS).map((letter) => letter.repeat(43)));
  const currentActor = async (sessionToken: string) =>
    known.has(sessionToken)
      ? { userId: ANA_ID, institutionId: ANA_ID }
      : { userId: null, institutionId: null };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createResearchAttachmentRoutes(createResearchAttachmentService(withActor, storage), {
      currentActor,
      currentActorWithInstitution: async (sessionToken) => ({
        ...(await currentActor(sessionToken)),
        institutionSlug: null,
      }),
    }),
  });
  const api = `http://127.0.0.1:${running.port}/api/v1`;
  const send = (method: string, path: string, who: keyof typeof TOKENS, body: unknown) =>
    fetch(`${api}${path}`, {
      method,
      headers: {
        origin: ORIGIN,
        cookie: `__Host-ductus_session=${token(who)}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  const get = (path: string, who: keyof typeof TOKENS) =>
    fetch(`${api}${path}`, { headers: { cookie: `__Host-ductus_session=${token(who)}` } });
  return {
    base,
    upload: (fileName: string, bytes: Buffer, who: keyof typeof TOKENS = "ana", extra = {}) =>
      send("POST", `/student/assignments/${Z1}/research-attachments`, who, {
        kind: "dataset",
        fileName,
        contentBase64: bytes.toString("base64"),
        ...DESCRIPTION,
        ...extra,
      }),
    describe: (id: string, expectedVersion: number, who: keyof typeof TOKENS = "ana", extra = {}) =>
      send("PUT", `/student/research-attachments/${id}`, who, {
        expectedVersion,
        ...DESCRIPTION,
        ...extra,
      }),
    mine: () => get(`/student/assignments/${Z1}/research-attachments`, "ana"),
    teacher: (who: keyof typeof TOKENS) =>
      get(`/teacher/assignments/${Z1}/students/${ANA_ID}/research-attachments`, who),
    read: (id: string, who: keyof typeof TOKENS) => get(`/research-attachments/${id}`, who),
  };
}

it("stores a research attachment once, with its reference, and reads it for the student and the teacher", async () => {
  const api = await start();
  const first = await api.upload("anketa.csv", CSV);
  expect(first.status).toBe(200);
  const body = (await first.json()) as {
    attachment: { attachmentId: string; version: number; description: { title: string } };
    created: boolean;
  };
  expect(body).toMatchObject({
    created: true,
    attachment: {
      kind: "dataset",
      fileName: "anketa.csv",
      mediaType: "text/csv",
      byteSize: CSV.length,
      sha256: createHash("sha256").update(CSV).digest("hex"),
      version: 1,
      description: { ...DESCRIPTION, title: "Izmišljena anketa o čitanju" },
      citation: {
        reference:
          "Horvat, A. i Babić, D. (2026). Izmišljena anketa o čitanju (verzija 1.0) [Skup podataka].",
        inText: "(Horvat i Babić, 2026)",
      },
    },
  });
  const again = await api.upload("drugo-ime.csv", CSV);
  expect(await again.json()).toMatchObject({
    created: false,
    attachment: { fileName: "anketa.csv" },
  });

  const id = body.attachment.attachmentId;
  expect((await api.read(id, "vesna")).status).toBe(404);
  expect(await (await api.teacher("vesna")).json()).toMatchObject({
    attachments: [],
    submission: { state: "none", submittedAt: null, manifestSha256: null, attachments: [] },
  });
  const askAna = async (statement: string) =>
    (
      await api.base.query<{ answer: string }>("SELECT pg_temp.ask('ana', $1) AS answer", [
        statement,
      ])
    ).rows[0]?.answer;
  expect(
    (
      await api.base.query<{ outcome: string }>(
        `SELECT pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a',64),
        '{"schemaVersion":5,"content":[]}', repeat('b',64)) AS outcome`,
      )
    ).rows[0]?.outcome,
  ).toBe("reserved");
  expect(await askAna("SELECT outcome FROM app.request_submission('doc-a', 1)")).toBe("requested");
  const { rows } = await api.base.query<{ statement: string }>(
    `SELECT format('SELECT outcome FROM app.record_submission(%L::uuid, %L)', id, content_hash) AS statement
       FROM evidence.submission_request WHERE document_id = 'doc-a'`,
  );
  expect(await askAna(rows[0]!.statement)).toBe("recorded");
  expect((await api.read(id, "vesna")).status).toBe(404);
  await api.base.exec(`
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
  const preparation = await api.base.query<{ statement: string }>(
    `SELECT format('SELECT issuance_id::text FROM app.prepare_submission_receipt(%L::uuid, ''key-a'', ''1'')', s.id) AS statement
       FROM evidence.submission s JOIN evidence.submission_request q ON q.id = s.submission_request_id
      WHERE q.document_id = 'doc-a'`,
  );
  const issuance = await askAna(preparation.rows[0]!.statement);
  const attachment = await api.base.query<{ statement: string }>(
    `SELECT format('SELECT outcome FROM app.attach_submission_receipt(%L::uuid, %L, %L::jsonb)',
       id, payload_digest_sha256, jsonb_build_object('algorithm', 'Ed25519', 'keyId', 'key-a',
         'keyVersion', '1', 'signatureEncoding', 'raw', 'signatureBase64Url', repeat('A', 86))) AS statement
       FROM evidence.submission_receipt_issuance WHERE id = $1`,
    [issuance],
  );
  expect(await askAna(attachment.rows[0]!.statement)).toBe("attached");

  for (const who of ["ana", "vesna"] as const) {
    const read = await api.read(id, who);
    expect(read.status).toBe(200);
    expect(read.headers.get("cache-control")).toBe("no-store");
    expect(((await read.json()) as { contentBase64: string }).contentBase64).toBe(
      CSV.toString("base64"),
    );
  }
  const list = await api.teacher("vesna");
  expect(list.status).toBe(200);
  expect(await list.json()).toMatchObject({
    attachments: [{ attachmentId: id }],
    submission: {
      state: "confirmed",
      submittedAt: expect.any(String),
      manifestSha256: expect.stringMatching(/^[0-9a-f]{64}$/u),
      attachments: [{ attachmentId: id }],
    },
  });
});

it("is 404 for anyone without a relation and 401 without a session", async () => {
  const api = await start();
  const id = (
    (await (await api.upload("anketa.csv", CSV)).json()) as {
      attachment: { attachmentId: string };
    }
  ).attachment.attachmentId;
  expect((await api.read(id, "dora")).status).toBe(404);
  expect((await api.read(id, "petra")).status).toBe(404);
  expect((await api.read(id, "marko")).status).toBe(404);
  expect((await api.teacher("dora")).status).toBe(404);
  expect((await api.teacher("petra")).status).toBe(404);
  expect((await api.describe(id, 1, "dora")).status).toBe(404);
  expect((await api.upload("anketa.csv", CSV, "vesna")).status).toBe(404);
  expect((await api.read("00000000-0000-4000-8000-00000000ffff", "ana")).status).toBe(404);
  expect((await api.read("nije-id", "ana")).status).toBe(404);
  const anonymous = await fetch(
    `http://127.0.0.1:${running!.port}/api/v1/research-attachments/${id}`,
  );
  expect(anonymous.status).toBe(401);
});

it("refuses bytes that are not the type of the name, an unknown type and a bad description", async () => {
  const api = await start();
  expect((await api.upload("anketa.pdf", CSV)).status).toBe(422);
  expect((await api.upload("podaci.json", Buffer.from([0x7b, 0xc0, 0xaf, 0x7d]))).status).toBe(422);
  expect((await api.upload("podaci.json", Buffer.from("nije JSON, izmisljeno"))).status).toBe(422);
  expect((await api.upload("stranica.html", Buffer.from("<p>izmišljeno</p>"))).status).toBe(422);
  expect((await api.upload("bez-nastavka", CSV)).status).toBe(422);
  // TEH-151: a package is the kind its name says, and one that unpacks past the limits is too large.
  const zip = (files: Record<string, Uint8Array>) => Buffer.from(zipSync(files));
  const types = { "[Content_Types].xml": strToU8("<Types/>") };
  const word = zip({ ...types, "word/document.xml": strToU8("<w/>") });
  expect((await api.upload("tablica.xlsx", word)).status).toBe(422);
  expect((await api.upload("arhiva.zip", word.subarray(0, 40))).status).toBe(422);
  const swollen = zip({ ...types, "xl/workbook.xml": new Uint8Array(1_000_000) });
  const refused = await api.upload("tablica.xlsx", swollen);
  expect(refused.status).toBe(413);
  expect(await refused.json()).toMatchObject({ error: "body_too_large" });
  expect((await api.upload("anketa.csv", Buffer.from([0x61, 0x00, 0x62]))).status).toBe(422);
  expect((await api.upload("anketa.csv", CSV, "ana", { title: "   " })).status).toBe(422);
  expect((await api.upload("anketa.csv", CSV, "ana", { authors: [] })).status).toBe(422);
  expect((await api.upload("anketa.csv", CSV, "ana", { year: 1800 })).status).toBe(422);
  expect((await api.upload("../anketa.csv", CSV)).status).toBe(422);
  const listed = (await (await api.mine()).json()) as { attachments: unknown[] };
  expect(listed.attachments).toEqual([]);
  const sheet = zip({ ...types, "xl/workbook.xml": strToU8("<workbook/>") });
  expect((await api.upload("tablica.xlsx", sheet)).status).toBe(200);
});

it("records the next description only from the newest version", async () => {
  const api = await start();
  const id = (
    (await (await api.upload("kod.py", Buffer.from("print('izmisljeno')\n"))).json()) as {
      attachment: { attachmentId: string };
    }
  ).attachment.attachmentId;
  const next = await api.describe(id, 1, "ana", { title: "Druga verzija", year: null });
  expect(next.status).toBe(200);
  expect(await next.json()).toMatchObject({
    attachment: {
      version: 2,
      mediaType: "text/plain",
      description: { title: "Druga verzija", year: null },
      citation: { inText: "(Horvat i Babić, b. g.)" },
    },
  });
  const stale = await api.describe(id, 1);
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({ code: "conflict" });
});

it("fixes the package while the work has a live submission", async () => {
  const api = await start();
  const id = (
    (await (await api.upload("anketa.csv", CSV)).json()) as {
      attachment: { attachmentId: string };
    }
  ).attachment.attachmentId;
  // Ana's submission request and record, written by the evidence owner as in the real flow.
  await api.base.exec(`
    CREATE TEMP TABLE due AS SELECT due_at FROM institution.assignment_version
     WHERE assignment_id = '${Z1}' AND version_no = 2;
    GRANT SELECT ON due TO PUBLIC;
    SET CONSTRAINTS ALL DEFERRED;
    SET LOCAL ROLE ductus_evidence;
    INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
    VALUES ('doc-a', '00000000-0000-4000-8000-00000000000a', 1, 0, '${ANA_ID}', pg_temp.h('e'));
    INSERT INTO evidence.submission_request (id, institution_id, assignment_id, assignment_version, project_id,
      document_id, principal_id, revision, content_hash, requested_at)
    VALUES ('00000000-0000-4000-8000-0000000000e3', '00000000-0000-4000-8000-00000000000a', '${Z1}', 2,
      'project-a', 'doc-a', '${ANA_ID}', 1, pg_temp.h('e'), clock_timestamp());
    INSERT INTO evidence.submission (submission_request_id, institution_id, principal_id, assignment_id,
      assignment_version, revision, artifact_hash, requested_at, due_at, recorded_at)
    SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision,
      q.content_hash, q.requested_at, (SELECT due_at FROM due), q.requested_at
      FROM evidence.submission_request q
     WHERE q.id = '00000000-0000-4000-8000-0000000000e3';
    SET CONSTRAINTS ALL IMMEDIATE;
    RESET ROLE;`);
  const locked = await api.describe(id, 1);
  expect(locked.status).toBe(409);
  expect(await locked.json()).toMatchObject({ code: "already_submitted" });
  expect((await api.upload("drugo.csv", Buffer.from("a;b\n"))).status).toBe(409);
  const mine = (await (await api.mine()).json()) as {
    submission: { state: string; manifestSha256: string; attachments: { attachmentId: string }[] };
  };
  expect(mine.submission.state).toBe("pending");
  expect(mine.submission.manifestSha256).toMatch(/^[0-9a-f]{64}$/u);
  expect(mine.submission.attachments.map((item) => item.attachmentId)).toEqual([id]);
  // Before the receipt the teacher sees no package (F-10).
  expect(await (await api.teacher("vesna")).json()).toMatchObject({
    submission: { state: "none", attachments: [] },
  });
});
