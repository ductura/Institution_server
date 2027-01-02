// SRV-1803 acceptance on the real RPCs in PostgreSQL, through the HTTP routes:
// (2) a work whose assignment does not allow import answers 403; (3) a file
// above the contract limit answers 413; (4) the imported text is marked
// evidenceKind imported and source import; plus the idempotent confirmation
// with one event and the refusals of another student. (1), append only, is
// db/main/tests/208-import-event.sql. Every person, document and text is
// invented; the documents are those of the shared pgTAP fixture.
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { strToU8, zipSync } from "fflate";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import { createWorkAttachments, type WithActor } from "../../database/index.ts";
import { createImportImageStoreFor, type ImportImageStore } from "../attachments/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { CEILING_IMPORT_SIZE_LIMITER, createImportRoutesFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const STUDENT = "D".repeat(43); // Ana, owner of doc-a
const OTHER_STUDENT = "E".repeat(43); // Dora, in K1 too
const TEACHER = "A".repeat(43); // Vesna, teacher of K1
const HEAD = '<?xml version="1.0" encoding="UTF-8"?>';

const DOCX = Buffer.from(
  zipSync({
    "[Content_Types].xml": strToU8(
      `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    ),
    "_rels/.rels": strToU8(
      `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    ),
    "word/document.xml": strToU8(
      `${HEAD}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Izmišljeni seminar</w:t></w:r></w:p><w:p><w:r><w:t>Uvezeni izmišljeni odlomak.</w:t></w:r></w:p></w:body></w:document>`,
    ),
  }),
).toString("base64");

async function pdf(): Promise<string> {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  document.addPage().drawText("Izmisljeni PDF odlomak.", { font, x: 30, y: 70 });
  return Buffer.from(await document.save()).toString("base64");
}

type TestDatabase = Awaited<ReturnType<typeof createTestDatabase>>;

/** The shared fixture and the import routes on the real RPCs, for doc-a. */
async function serveImports(
  db: TestDatabase,
  imagesFor?: (withActor: WithActor) => ImportImageStore,
) {
  // Another suite may have committed its own imports to this database. Every
  // other row, of any work, is written by this test and has to be accounted for.
  const { rows } = await db.query<{ ids: string[] }>(
    "SELECT coalesce(array_agg(import_id::text), '{}') AS ids FROM collaboration.import_event",
  );
  const earlier = rows[0]!.ids;
  await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
  await db.exec(
    readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
      /^\\ir institution\.inc\r?\n/mu,
      "",
    ),
  );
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
  const server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: imagesFor
      ? createImportRoutesFor({ withActor }, CEILING_IMPORT_SIZE_LIMITER, imagesFor(withActor))
      : createImportRoutesFor({ withActor }),
  });
  const url = `http://127.0.0.1:${server.port}/api/v1/works/doc-a/imports`;
  const post = (token: string, target: string, body: unknown) =>
    fetch(target, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "content-type": "application/json",
        cookie: `__Host-ductus_session=${token}`,
      },
      body: JSON.stringify(body),
    });
  return { server, url, post, withActor, earlier };
}

async function checkImport(fileFormat: "docx" | "pdf") {
  const fileBase64 = fileFormat === "docx" ? DOCX : await pdf();
  const fileName = `Seminar.${fileFormat}`;
  const nodes =
    fileFormat === "docx"
      ? [
          { type: "heading", level: 1, children: [{ text: "Izmišljeni seminar" }] },
          { type: "paragraph", children: [{ text: "Uvezeni izmišljeni odlomak." }] },
        ]
      : [{ type: "paragraph", children: [{ text: "Izmisljeni PDF odlomak." }] }];
  const db = await createTestDatabase("main", { authority: true });
  try {
    const { server, url, post, earlier } = await serveImports(db);
    try {
      // (4) the preview: imported text over the database's revision.
      const prepared = await post(STUDENT, url, { fileBase64, fileName });
      expect(prepared.status).toBe(201);
      const preview = (await prepared.json()) as Record<string, unknown> & {
        importId: string;
        manifestSha256: string;
      };
      expect(preview).toMatchObject({
        source: "import",
        evidenceKind: "imported",
        baseRevision: 0,
        fileFormat,
        fileName,
        content: { nodes },
      });
      const stored = await db.query<{
        manifestSha256: string;
        fileName: string;
        fileFormat: string;
      }>(
        'SELECT manifest_sha256 AS "manifestSha256", file_name AS "fileName", file_format AS "fileFormat" FROM collaboration.import_event WHERE import_id::text <> ALL($1::text[])',
        [earlier],
      );
      expect(stored.rows).toEqual([
        { manifestSha256: preview.manifestSha256, fileName, fileFormat },
      ]);

      // Only the student owner imports.
      for (const token of [OTHER_STUDENT, TEACHER]) {
        expect((await post(token, url, { fileBase64, fileName: null })).status).toBe(404);
      }

      // The idempotent confirmation: one event, the same for a retry; another student finds nothing.
      const confirmUrl = `${url}/${preview.importId}/confirm`;
      const body = { importId: preview.importId, manifestSha256: preview.manifestSha256 };
      expect((await post(OTHER_STUDENT, confirmUrl, body)).status).toBe(404);
      const first = await post(STUDENT, confirmUrl, body);
      expect(first.status).toBe(200);
      const event = ((await first.json()) as { eventId: string }).eventId;
      const again = await post(STUDENT, confirmUrl, body);
      expect(await again.json()).toEqual({ importId: preview.importId, eventId: event });
      const mismatch = await post(STUDENT, confirmUrl, {
        ...body,
        manifestSha256: "0".repeat(64),
      });
      expect(mismatch.status).toBe(409);
      const events = await db.query<{ n: number }>(
        "SELECT count(*)::integer AS n FROM collaboration.import_confirmation WHERE import_id::text <> ALL($1::text[])",
        [earlier],
      );
      expect(events.rows).toEqual([{ n: 1 }]);

      // (3) a file one byte above the contract limit.
      const tooLarge = Buffer.alloc(2 * 1024 * 1024 + 1, 0x50).toString("base64");
      expect((await post(STUDENT, url, { fileBase64: tooLarge, fileName: null })).status).toBe(413);

      // (2) the assignment's new version turns import off: 403, nothing prepared.
      await db.exec(`
      INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type,
        opens_at, due_at, ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
      VALUES ('00000000-0000-4000-8000-0000000000a1', 3, 'Z1', 'Upute za izmišljeni zadatak.', 'essay', now(),
        now() + interval '30 days', 'partially_allowed', '{proofreading}', 'extended', false,
        (SELECT created_by FROM institution.assignment WHERE id = '00000000-0000-4000-8000-0000000000a1'));
      UPDATE institution.assignment SET current_version = 3 WHERE id = '00000000-0000-4000-8000-0000000000a1';
    `);
      const refused = await post(STUDENT, url, { fileBase64, fileName: null });
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ error: "import_not_allowed" });
      const count = await db.query<{ n: number }>(
        "SELECT count(*)::integer AS n FROM collaboration.import_event WHERE import_id::text <> ALL($1::text[])",
        [earlier],
      );
      expect(count.rows).toEqual([{ n: 1 }]);
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
}

it.each(["docx", "pdf"] as const)("imports and confirms %s with the student gate", checkImport);

it.each(["docx", "pdf"] as const)(
  "R-48: a keyed %s preparation preserves the exact preview order only for a confirmed import",
  async (format) => {
    const db = await createTestDatabase("main", { authority: true });
    try {
      const { server, url, post, withActor } = await serveImports(db);
      try {
        const file = {
          fileBase64: format === "docx" ? DOCX : await pdf(),
          fileName: null,
          requestKey: "0f0f0f0f-0000-4000-8000-0000000000ab",
        };
        const prepare = async () => {
          const response = await post(STUDENT, url, file);
          expect(response.status).toBe(201);
          return (await response.json()) as {
            importId: string;
            manifestSha256: string;
            baseRevision: number;
            content: { nodes: { id: string }[] };
          };
        };
        const preview = await prepare();
        const { importId, manifestSha256, baseRevision, content } = preview;
        expect(content.nodes).toHaveLength(format === "docx" ? 2 : 1);
        const lookup = async () =>
          (
            await withActor(STUDENT, (tx) =>
              tx.query(
                `SELECT preview_node_ids AS "previewNodeIds", content_sha256 AS "contentSha256"
               FROM collaboration.confirmed_import_nodes($1, $2, $3, $4)`,
                ["doc-a", importId, manifestSha256, baseRevision],
              ),
            )
          ).rows;
        expect(await lookup()).toEqual([]);
        const confirm = async () => {
          const response = await post(STUDENT, `${url}/${importId}/confirm`, {
            importId,
            manifestSha256,
          });
          expect(response.status).toBe(200);
          return response.json();
        };
        const confirmed = await confirm();
        expect(await prepare()).toEqual(preview);
        expect(await confirm()).toEqual(confirmed);
        // The complete set of keys in these two v2 fixtures, in JCS order.
        const canonical = JSON.stringify(content, [
          "children",
          "id",
          "level",
          "marks",
          "nodes",
          "schemaVersion",
          "sources",
          "text",
          "type",
        ]);
        expect(JSON.parse(canonical)).toEqual(content);
        expect(await lookup()).toEqual([
          {
            previewNodeIds: content.nodes.map((node) => node.id),
            contentSha256: createHash("sha256").update(canonical).digest("hex"),
          },
        ]);
      } finally {
        await server.close();
      }
    } finally {
      await db.close();
    }
  },
);

// SRV-SEED-DOCX-PREGLED: an invented DOCX through preview, prepare and
// confirmation; then the work is submitted, and on the submitted work the
// preview is refused with 403 before the file is read and writes nothing: the
// gate's work_takes_import is false once app.document_submitted is true.
it("refuses the DOCX preview on a submitted work and writes nothing", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    const { server, url, post, earlier } = await serveImports(db);
    try {
      const file = { fileBase64: DOCX, fileName: "Esej.docx" };
      const state = async () =>
        (
          await db.query(
            `SELECT
            (SELECT to_jsonb(d) FROM evidence.document d WHERE d.id = 'doc-a') AS document,
            (SELECT count(*)::integer FROM institution.work_attachment) AS attachments,
            (SELECT count(*)::integer FROM collaboration.import_event WHERE import_id::text <> ALL($1::text[])) AS prepared,
            (SELECT count(*)::integer FROM collaboration.import_confirmation WHERE import_id::text <> ALL($1::text[])) AS confirmed`,
            [earlier],
          )
        ).rows[0];

      // An open work: the preview reads the file and stores nothing.
      const before = await state();
      const preview = await post(STUDENT, `${url}/preview`, file);
      expect(preview.status).toBe(200);
      expect(await preview.json()).toMatchObject({ source: "import", fileFormat: "docx" });
      expect(await state()).toEqual(before);
      expect((await post(STUDENT, `${url}/review`, file)).status).toBe(200);
      expect(await state()).toEqual(before);

      // Prepare and confirm on revision 0, as the seed does before its commit.
      const prepared = await post(STUDENT, url, file);
      expect(prepared.status).toBe(201);
      const { importId, manifestSha256 } = (await prepared.json()) as {
        importId: string;
        manifestSha256: string;
      };
      const confirmed = await post(STUDENT, `${url}/${importId}/confirm`, {
        importId,
        manifestSha256,
      });
      expect(confirmed.status).toBe(200);

      // Revision 1 and its submission, through the fixture's RPC helpers.
      const record = await db.query<{ outcome: string }>(`SELECT
          pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0,
            repeat('a', 64), repeat('d', 64), repeat('b', 64)) AS outcome`);
      expect(record.rows[0]?.outcome).toBe("reserved");
      await db.exec(
        `SELECT pg_temp.ask('ana', 'SELECT outcome FROM app.request_submission(''doc-a'', 1)')`,
      );
      const submission = await db.query<{ outcome: string }>(`SELECT pg_temp.ask('ana', format(
          'SELECT outcome FROM app.record_submission(%L::uuid, %L)',
          (SELECT id::text FROM evidence.submission_request WHERE document_id = 'doc-a'), pg_temp.h('d')
        )) AS outcome`);
      expect(submission.rows[0]?.outcome).toBe("recorded");

      // The submitted work: preview and prepare are refused, nothing changes.
      const submitted = await state();
      expect(submitted).toMatchObject({ prepared: 1, confirmed: 1 });
      for (const target of [`${url}/preview`, `${url}/review`, url]) {
        const refused = await post(STUDENT, target, file);
        expect(refused.status).toBe(403);
        expect(await refused.json()).toMatchObject({ error: "import_not_allowed" });
      }
      expect(await state()).toEqual(submitted);
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
});

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAANSURBVBhXY2BgYGAAAAAFAAGKM+MAAAAAAElFTkSuQmCC",
  "base64",
);
/** An invented DOCX with one paragraph and one picture. */
const WITH_PICTURE = Buffer.from(
  zipSync({
    "[Content_Types].xml": strToU8(
      `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    ),
    "_rels/.rels": strToU8(
      `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
    ),
    "word/_rels/document.xml.rels": strToU8(
      `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId7" Type="${REL}/image" Target="media/a.png"/></Relationships>`,
    ),
    "word/document.xml": strToU8(
      `${HEAD}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${REL}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body><w:p><w:r><w:t>Tekst uz sliku</w:t></w:r><w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="1"/><a:graphic><a:graphicData><a:blip r:embed="rId7"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p></w:body></w:document>`,
    ),
    "word/media/a.png": PNG,
  }),
).toString("base64");

it("the review adds no attachment, no file and no used space", async () => {
  const directory = mkdtempSync(join(tmpdir(), "uvoz-pregled-"));
  const db = await createTestDatabase("main", { authority: true });
  try {
    const { server, url, post, withActor } = await serveImports(db, (actor) =>
      createImportImageStoreFor(
        { withActor: actor },
        { ["DUCTURA_ATTACHMENT_DIRECTORY"]: directory },
        directory,
      ),
    );
    try {
      const attachments = createWorkAttachments(withActor);
      const assignment = (await attachments.assignmentOfWork(STUDENT, "doc-a"))!;
      // The used space of a work is the sum of its list (SL-1).
      const state = async () => ({
        listed: await attachments.list(STUDENT, assignment, null),
        stored: (
          await db.query<{ count: number; bytes: number }>(
            `SELECT count(*)::integer AS count, coalesce(sum(byte_size), 0)::integer AS bytes
             FROM institution.work_attachment`,
          )
        ).rows[0]!,
        files: readdirSync(directory).length,
      });
      const file = { fileBase64: WITH_PICTURE, fileName: "Slika.docx" };
      const before = await state();
      expect(before).toMatchObject({ listed: { status: "read", attachments: [] }, files: 0 });

      const unsaved = await post(STUDENT, `${url}/review`, file);
      expect(unsaved.status).toBe(200);
      expect(await unsaved.json()).toMatchObject({
        omitted: [{ omittedKind: "image", count: 1 }],
        content: { schemaVersion: 5, nodes: [{ type: "paragraph" }] },
      });
      expect(await state()).toEqual(before);

      // Another student and the teacher find no work on either route.
      for (const target of ["preview-lists", "review"]) {
        for (const token of [OTHER_STUDENT, TEACHER]) {
          const refused = await post(token, `${url}/${target}`, file);
          expect(refused.status).toBe(404);
          expect(await refused.json()).toMatchObject({ error: "not_found" });
        }
      }
      expect(await state()).toEqual(before);

      // The control: the preview with lists stores the same picture, so the state can change.
      const saved = await post(STUDENT, `${url}/preview-lists`, file);
      expect(saved.status).toBe(200);
      expect(await saved.json()).toMatchObject({ omitted: [] });
      const after = await state();
      expect(after).toMatchObject({
        listed: { attachments: [{ mediaType: "image/png" }] },
        stored: { count: before.stored.count + 1 },
        files: 1,
      });
      expect(after.stored.bytes).toBeGreaterThan(before.stored.bytes);
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

// ED-POB-62-SRV: the whole content of a DOCX, prepared and confirmed on the real RPCs.
it("confirms a DOCX as document v5 once, and refuses a stale base revision", async () => {
  const directory = mkdtempSync(join(tmpdir(), "uvoz-potvrda-"));
  const db = await createTestDatabase("main", { authority: true });
  try {
    const { server, url, post, earlier } = await serveImports(db, (actor) =>
      createImportImageStoreFor(
        { withActor: actor },
        { ["DUCTURA_ATTACHMENT_DIRECTORY"]: directory },
        directory,
      ),
    );
    try {
      const file = {
        fileBase64: WITH_PICTURE,
        fileName: "Slika.docx",
        requestKey: "0f0f0f0f-0000-4000-8000-0000000000cd",
      };
      type Answer = { importId: string; manifestSha256: string; baseRevision: number };
      const prepare = async (body: object): Promise<Answer> => {
        const response = await post(STUDENT, `${url}/file`, body);
        expect(response.status).toBe(201);
        return (await response.json()) as Answer;
      };
      const confirm = ({ importId, manifestSha256 }: Answer, token = STUDENT) =>
        post(token, `${url}/${importId}/confirm`, { importId, manifestSha256 });
      const count = async () =>
        (
          await db.query(
            `SELECT
              (SELECT count(*)::integer FROM collaboration.import_event WHERE import_id::text <> ALL($1::text[])) AS prepared,
              (SELECT count(*)::integer FROM collaboration.import_confirmation WHERE import_id::text <> ALL($1::text[])) AS confirmed`,
            [earlier],
          )
        ).rows[0];

      for (const token of [OTHER_STUDENT, TEACHER])
        expect((await post(token, `${url}/file`, file)).status).toBe(404);
      const first = await prepare(file);
      expect(first).toMatchObject({
        baseRevision: 0,
        content: { schemaVersion: 5, nodes: [{ type: "paragraph" }, { type: "image" }] },
      });
      // The same request twice is one import, its confirmation twice one event.
      expect(await prepare(file)).toEqual(first);
      expect(await count()).toEqual({ prepared: 1, confirmed: 0 });
      // The key with another file is refused and stores nothing.
      const other = await post(STUDENT, `${url}/file`, { ...file, fileBase64: DOCX });
      expect(other.status).toBe(422);
      expect((await confirm(first, OTHER_STUDENT)).status).toBe(404);
      const confirmed = await confirm(first);
      expect(confirmed.status).toBe(200);
      expect(await (await confirm(first)).json()).toEqual(await confirmed.json());
      expect(await count()).toEqual({ prepared: 1, confirmed: 1 });

      // A revision stored after the preparation: the import has to be prepared again.
      const stale = await prepare({ fileBase64: DOCX, fileName: null });
      await db.exec(
        `SELECT pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0,
           repeat('a', 64), repeat('d', 64), repeat('b', 64))`,
      );
      const refused = await confirm(stale);
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({ error: "import_revision_changed" });
      expect(await count()).toEqual({ prepared: 2, confirmed: 1 });
      expect(await prepare({ fileBase64: DOCX, fileName: null })).toMatchObject({
        baseRevision: 1,
      });
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
