// OC-83 acceptance over HTTP against the migrated PostgreSQL: the package of a published grade
// carries a table of contents with hashes and only what of the own work the student already
// reads. Another student, a teacher of the work, a teacher of another course, an administrator
// and another institution get the 404 of a missing work. Invented people, works and texts only.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { expect, it, vi } from "vitest";

import { createTestDatabase, exclusive } from "../../../test-support/database/index.ts";
import { unzipStored } from "../../../test-support/portable-record/index.ts";
import type { WithActor } from "../../database/index.ts";
import { verifyGradeRecord } from "../../downloads/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";
import { createWorkRubricRoutesFor } from "../work-rubric/index.ts";

import { createGradeRecordRouteFor } from "./grade-record.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
// Tokens of db/main/tests/fixtures/institution.inc: one letter per person, by id.
const TEACHER = "A".repeat(43); // vesna, teacher of K1
const OWNER = "D".repeat(43); // ana, student of K1, owner of doc-a
const OTHERS = {
  "teacher of the work": TEACHER,
  "teacher of another course": "B".repeat(43),
  administrator: "C".repeat(43),
  "another student of the course": "E".repeat(43),
  "another institution": "I".repeat(43),
};
const TEXT = '{"nodes":[],"schemaVersion":1,"title":"Izmišljeni rad"}';
const FORM =
  '{"formId":"test-izjava","formSchema":"ductura-declaration-form-v1","formVersion":1,"text":"Izmišljeni obrazac."}';
const sha256 = (data: string) => createHash("sha256").update(data).digest("hex");
type Json = Record<string, unknown>;

it("gives the owner the checked package of the published grade and everyone else 404", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let running: Awaited<ReturnType<typeof startServer>> | undefined;
  const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const fixture = (name: string) => readFileSync(new URL(name, FIXTURES), "utf8");
    await db.exec(
      fixture("institution.inc").replace(/^CREATE EXTENSION IF NOT EXISTS pgtap;\r?\n/mu, ""),
    );
    await db.exec(fixture("evidence-acceptance.inc").replace(/^\\ir institution\.inc\r?\n/mu, ""));

    await db.exec(`
      SET LOCAL ROLE ductus_identity;
      INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
        SELECT id, institution_id, 'Izmišljenko', 'Prezimenić' FROM person;
      RESET ROLE;
    `);

    // A row of the named statement changed on its way: what the reader must refuse.
    let corrupt: { statement: string; change: (row: Json) => Json } | null = null;
    const withActor: WithActor = (token, run) =>
      exclusive(db, async () => {
        await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
        await db.exec("SET LOCAL ROLE ductus_app");
        try {
          return await run({
            async query<Row>(text: string, values?: readonly unknown[]) {
              const { rows } = await db.query<Row>(text, [...(values ?? [])]);
              const hit = corrupt !== null && text.includes(corrupt.statement) ? corrupt : null;
              const sent = hit === null ? rows : rows.map((row) => hit.change(row as Json) as Row);
              return { rows: sent, rowCount: sent.length };
            },
          });
        } finally {
          await db.exec("RESET ROLE");
          await db.query("SELECT set_config('app.session_token', '', true)");
        }
      });
    const ask = async (actor: string, sql: string) =>
      (await db.query<{ answer: string }>("SELECT pg_temp.ask($1, $2) AS answer", [actor, sql]))
        .rows[0]?.answer;
    const scalar = async (sql: string, values: unknown[] = []) =>
      (await db.query<{ value: string }>(sql, values)).rows[0]!.value;
    const comment = (body: string, publish: boolean) =>
      withActor(TEACHER, async (tx) => {
        await tx.query("SELECT collaboration.create_comment_draft_v2('doc-a', $1, NULL, 'must')", [
          body,
        ]);
        if (publish) await tx.query("SELECT collaboration.publish_comments('doc-a')");
      });

    running = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: [
        ...createWorkRubricRoutesFor({ withActor }),
        createGradeRecordRouteFor({ withActor }),
      ],
    });
    const base = `http://127.0.0.1:${running.port}/api/v1`;
    const teach = async (method: string, path: string, payload: unknown) => {
      const response = await fetch(`${base}/teacher/works/doc-a/${path}`, {
        method,
        headers: {
          cookie: `__Host-ductus_session=${TEACHER}`,
          origin: ORIGIN,
          "content-type": "application/json",
        },
        body: JSON.stringify(payload),
      });
      expect([path, response.status]).toEqual([path, 200]);
    };
    const get = (token: string | null, id = "doc-a", headers: Record<string, string> = {}) =>
      fetch(`${base}/student/works/${encodeURIComponent(id)}/grade-record`, {
        headers: {
          ...(token === null ? {} : { cookie: `__Host-ductus_session=${token}` }),
          ...headers,
        },
      });
    const open = async () => {
      const response = await get(OWNER);
      expect(response.status).toBe(200);
      const bytes = Buffer.from(await response.arrayBuffer());
      expect(response.headers.get("x-content-sha256")).toBe(
        createHash("sha256").update(bytes).digest("hex"),
      );
      const files = new Map([...unzipStored(bytes)]);
      expect(verifyGradeRecord(files)).toBeNull();
      const text = (name: string) => new TextDecoder().decode(files.get(name));
      return {
        response,
        bytes,
        names: [...files.keys()],
        text,
        all: [...files.keys()].map(text).join("\n"),
        json: (name: string) => JSON.parse(text(name)) as Json,
      };
    };

    // The student saves revision 1, confirms the declaration for it and submits it.
    expect(
      await scalar(
        `SELECT pg_temp.call('ana', 'pkg-a', 'zahtjev-1', pg_temp.descriptor(), 0,
           repeat('a', 64), $1, repeat('b', 64)) AS value`,
        [TEXT],
      ),
    ).toBe("reserved");
    const declaration = {
      baseVersion: 0,
      revision: 1,
      confirm: true,
      form: { formId: "test-izjava", formVersion: 1, formSha256: sha256(FORM) },
      ownWork: { confirmed: true },
      humanHelp: { received: false, entries: [] },
      ai: { use: "not_used", attachments: [], declaredTools: [], externalAttachmentIds: [] },
    };
    const saved = await scalar(
      `SELECT pg_temp.ask('ana', format('SELECT declaration.save_statement({z1}, %L::jsonb, %L)',
         $1::text, $2::text)) AS value`,
      [JSON.stringify(declaration), FORM],
    );
    expect(JSON.parse(saved)).toMatchObject({ statement: { state: "confirmed" } });
    expect(await ask("ana", "SELECT outcome FROM app.request_submission('doc-a', 1)")).toBe(
      "requested",
    );
    const request = await scalar(
      "SELECT id::text AS value FROM evidence.submission_request WHERE document_id = 'doc-a'",
    );
    expect(
      await ask(
        "ana",
        `SELECT outcome FROM app.record_submission('${request}'::uuid, '${sha256(TEXT)}')`,
      ),
    ).toBe("recorded");

    // A draft grade, no justification yet: nothing says that a grade exists.
    await comment("Izmišljeni objavljeni komentar.", true);
    await teach("PUT", "grade", { grade: "3", reason: null, publish: false });
    expect((await get(OWNER)).status).toBe(404);
    await teach("POST", "assessment-publication", {
      rubricVersion: 0,
      selectedLevels: [{ criterionId: "sources", level: 1 }],
      feedback: "Izmišljeno obrazloženje.",
    });
    expect((await get(OWNER)).status).toBe(404);
    await teach("PUT", "grade", {
      grade: "4",
      reason: "Izmišljeni razlog.",
      publish: true,
      points: { value: 17.5, max: 20 },
    });

    // The receipt is not signed yet: the submission waits, the text is already the submitted one.
    const waiting = await open();
    expect(waiting.json("ocjena.json")).toMatchObject({
      submission: { revision: 1, receipt: null, artifactSha256: sha256(TEXT) },
    });
    expect(waiting.text("rad.json")).toBe(TEXT);

    const signature = JSON.stringify({
      algorithm: "Ed25519",
      keyId: "key-a",
      keyVersion: "1",
      signatureEncoding: "raw",
      signatureBase64Url: "A".repeat(86),
    });
    await db.exec(`
      SET LOCAL ROLE ductus_evidence;
      INSERT INTO evidence.signing_key
        (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
      SELECT 'key-a', '1', '00000000-0000-4000-8000-0000000000d1'::uuid, pg_temp.id('fak_a'), 'receipt', 'Ed25519',
        'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('11', 32), 'hex'), 'base64'), '='), '+/', '-_'),
        date_trunc('minute', now()) - interval '1 day';
      RESET ROLE;
    `);
    const submission = await scalar(
      "SELECT id::text AS value FROM evidence.submission WHERE submission_request_id = $1",
      [request],
    );
    expect(
      await ask(
        "ana",
        `SELECT a.outcome FROM app.prepare_submission_receipt('${submission}'::uuid, 'key-a', '1') p
          CROSS JOIN LATERAL app.attach_submission_receipt(
            p.issuance_id, p.payload_digest_sha256, '${signature}'::jsonb) a`,
      ),
    ).toBe("attached");

    // Later drafts of the teacher never reach the package and do not change it.
    const before = await open();
    await teach("PUT", "grade", { grade: "1", reason: "Izmišljena skica.", publish: false });
    await comment("Izmišljeni neobjavljeni komentar.", false);
    const record = await open();
    expect(record.bytes.equals(before.bytes)).toBe(true);
    expect(record.all).not.toMatch(/skica\.|neobjavljeni komentar/u);

    expect(record.names).toEqual([
      "manifest.json",
      "zapis-ocjene.txt",
      "ocjena.json",
      "rubrika.json",
      "komentari.json",
      "izjava.json",
      "rad.json",
      "procitaj-me.txt",
    ]);
    expect(Object.fromEntries(record.response.headers)).toMatchObject({
      "content-type": "application/zip",
      "content-disposition": 'attachment; filename="zapis-ocjene.zip"',
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    });
    expect(record.json("ocjena.json")).toMatchObject({
      official: false,
      documentId: "doc-a",
      grade: { grade: "4", points: { value: 17.5, max: 20 }, rubricVersion: 0 },
      submission: {
        revision: 1,
        artifactSha256: sha256(TEXT),
        submittedAfterGrade: false,
        receipt: { submissionId: submission, artifactSha256: sha256(TEXT) },
      },
    });
    expect((record.json("ocjena.json").history as unknown[]).length).toBe(1);
    expect(record.json("rubrika.json")).toMatchObject({
      rubricVersion: 0,
      justifiesGrade: true,
      selectedLevels: [{ criterionId: "sources", level: 1 }],
      feedback: "Izmišljeno obrazloženje.",
    });
    expect(record.json("komentari.json").comments).toMatchObject([
      { authorRole: "teacher", body: "Izmišljeni objavljeni komentar.", kind: "must" },
    ]);
    expect(record.json("izjava.json")).toMatchObject({
      declaration: { formText: "Izmišljeni obrazac.", payload: { ai: { use: "not_used" } } },
    });
    // No name of a person, the student's own neither.
    expect(record.all).not.toMatch(/Izmišljenko|Prezimenić/u);

    // Everyone else reads the 404 of a missing work, byte for byte but the request id.
    const missing = (await (await get(OWNER, "doc-nepostojeci")).json()) as Json;
    for (const [who, token] of Object.entries(OTHERS)) {
      const response = await get(token);
      expect([who, response.status]).toEqual([who, 404]);
      expect({ ...((await response.json()) as Json), requestId: missing.requestId }).toEqual(
        missing,
      );
    }
    for (const id of [" doc-a", "x".repeat(257), "doc\u0000a"]) {
      expect((await get(OWNER, id)).status).toBe(404);
    }
    expect((await get(null)).status).toBe(401);
    expect((await get("X".repeat(43))).status).toBe(401);
    expect((await get(OWNER, "doc-a", { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await get(OWNER, "doc-a", { "sec-fetch-site": "same-origin" })).status).toBe(200);
    expect(stderr).not.toHaveBeenCalled();

    // A row of an unexpected shape is 503 with a closed reason on stderr, never a shorter package.
    const broken: [string, (row: Json) => Json, string][] = [
      ["read_work_grade(", (row) => ({ ...row, grade: "9" }), "grade_malformed"],
      ["read_assessment_publication", () => ({}), "justification_malformed"],
      ["student_archive", () => ({}), "archive_malformed"],
      ["my_submission_state", () => ({}), "submission_malformed"],
      ["list_comments_v3", (row) => ({ ...row, authorRole: "admin" }), "comments_malformed"],
      ["list_comments_v3", (row) => ({ ...row, body: null }), "comments_malformed"],
      ["read_statement", () => ({ result: { status: "ok" } }), "declaration_malformed"],
      ["read_work_export", (row) => ({ ...row, body: "drugi tekst" }), "text_mismatch"],
    ];
    for (const [statement, change, reason] of broken) {
      corrupt = { statement, change };
      stderr.mockClear();
      const response = await get(OWNER);
      expect([statement, response.status]).toEqual([statement, 503]);
      expect(JSON.parse(String(stderr.mock.calls[0]?.[0]))).toEqual({
        event: "grade_record_unavailable",
        reason,
        requestId: response.headers.get("x-request-id"),
      });
    }
  } finally {
    stderr.mockRestore();
    await running?.close();
    await db.close();
  }
});
