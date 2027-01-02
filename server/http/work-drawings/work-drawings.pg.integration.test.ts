// PRILOG-CRTEZ-VERZIJE-SRV: the drawing routes as mounted (the real service
// and port) over the migrated database and a temporary store. The student
// records a DWG with its PDF image and later versions, an SVG and a PNG that
// are their own image; the teacher of the course reads the history, the image
// and the file; a student of the same course and a teacher of another
// institution get 404; the bytes are checked against the file type; every
// version is in the evidence; a live submission fixes the drawings. Fixture
// people only (db/main/tests/fixtures/institution.inc, evidence-acceptance.inc);
// the drawings and their titles are invented.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";

import { afterEach, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { attachmentStorage } from "../attachments/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createWorkDrawingRoutes, replayDrawingVersionsRoute } from "./index.ts";
import { createWorkDrawingService } from "./service.ts";

const fixture = (name: string) =>
  readFileSync(new URL(`../../../db/main/tests/fixtures/${name}`, import.meta.url), "utf8");
const ORIGIN = "https://ductura.example.invalid";
const Z1 = "00000000-0000-4000-8000-0000000000a1";
const ANA_ID = "00000000-0000-4000-8000-000000000104";
const TOKENS = { vesna: "A", marko: "B", ana: "D", dora: "E", petra: "I" } as const;
type Who = keyof typeof TOKENS;
const token = (who: Who) => TOKENS[who].repeat(43);
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const b64 = (bytes: Buffer) => bytes.toString("base64");
const DWG = Buffer.from("AC1032\0\0izmisljeni tlocrt prizemlja", "latin1");
const DWG_2 = Buffer.from("AC1032\0\0izmisljeni tlocrt prizemlja, prozori", "latin1");
const PDF = Buffer.from("%PDF-1.7\n%izmisljeni prikaz tlocrta\n%%EOF\n", "latin1");
const DXF = Buffer.from("  0\nSECTION\n  2\nENTITIES\n  0\nENDSEC\n  0\nEOF\n", "latin1");
/** An invented 1 x 1 PNG, and the same with a tEXt chunk the server must remove. */
const CLEAN_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAANSURBVBhXY2BgYGAAAAAFAAGKM+MAAAAAAElFTkSuQmCC",
  "base64",
);
const TEXT_CHUNK = (() => {
  const body = Buffer.from("tEXtAuthor\0Izmisljeni autor", "latin1");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length - 4);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
})();
const PNG_WITH_TEXT = Buffer.concat([
  CLEAN_PNG.subarray(0, 33),
  TEXT_CHUNK,
  CLEAN_PNG.subarray(33),
]);
const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><script>alert(1)</script>' +
  '<rect width="40" height="20" fill="#000"/></svg>';

type Version = {
  versionId: string;
  version: number;
  summary: string | null;
  authorId: string;
  file: { fileName: string; mediaType: string; byteSize: number; sha256: string };
  preview: { mediaType: string; byteSize: number; sha256: string; sameAsFile: boolean };
};
type Drawing = { drawingId: string; title: string; versions: Version[] };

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
  directory = await mkdtemp(join(tmpdir(), "ductura-drawings-"));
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
    routes: [
      ...createWorkDrawingRoutes(createWorkDrawingService(withActor, storage), {
        currentActor,
        currentActorWithInstitution: async (sessionToken) => ({
          ...(await currentActor(sessionToken)),
          institutionSlug: null,
        }),
      }),
      replayDrawingVersionsRoute(withActor),
    ],
  });
  const api = `http://127.0.0.1:${running.port}/api/v1`;
  const post = (path: string, who: Who, body: unknown) =>
    fetch(`${api}${path}`, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        cookie: `__Host-ductus_session=${token(who)}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  const get = (path: string, who: Who) =>
    fetch(`${api}${path}`, { headers: { cookie: `__Host-ductus_session=${token(who)}` } });
  return {
    base,
    create: (
      fileName: string,
      file: Buffer,
      preview: Buffer | null,
      who: Who = "ana",
      extra = {},
    ) =>
      post(`/student/assignments/${Z1}/drawings`, who, {
        title: "  Tlocrt prizemlja  ",
        summary: null,
        fileName,
        contentBase64: b64(file),
        previewBase64: preview === null ? null : b64(preview),
        ...extra,
      }),
    next: (
      drawingId: string,
      expectedVersion: number,
      file: Buffer,
      who: Who = "ana",
      extra = {},
    ) =>
      post(`/student/drawings/${drawingId}/versions`, who, {
        expectedVersion,
        summary: "Dodani prozori na sjevernom zidu.",
        fileName: "tlocrt.dwg",
        contentBase64: b64(file),
        previewBase64: b64(PDF),
        ...extra,
      }),
    mine: () => get(`/student/assignments/${Z1}/drawings`, "ana"),
    teacher: (who: Who) => get(`/teacher/assignments/${Z1}/students/${ANA_ID}/drawings`, who),
    preview: (versionId: string, who: Who) =>
      get(`/work-drawing-versions/${versionId}/preview`, who),
    file: (versionId: string, who: Who) => get(`/work-drawing-versions/${versionId}/file`, who),
    places: (who: Who, documentId = "doc-a") =>
      get(`/works/${documentId}/replay-drawing-versions`, who),
  };
}

const drawingOf = async (response: Response) =>
  (await response.json()) as { drawing: Drawing; created: boolean };
const DOCUMENT = '{"schemaVersion":5,"content":[]}';

async function saveDrawingWork(base: TestDatabase, segmentHash: string) {
  const { rows } = await base.query<{ outcome: string }>(
    `SELECT pg_temp.call('ana', 'pkg-a', 'r-1', pg_temp.descriptor(p_segment => 'seg-1', p_hash => $1),
                         0, repeat('a',64), $2, $1) AS outcome`,
    [segmentHash, DOCUMENT],
  );
  expect(rows[0]?.outcome).toBe("reserved");
}

async function submitDrawingWork(base: TestDatabase) {
  const requested = await base.query<{ outcome: string }>(
    `SELECT pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$) AS outcome`,
  );
  expect(requested.rows[0]?.outcome).toBe("requested");
  const recorded = await base.query<{ outcome: string }>(
    `SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
       id, content_hash)) AS outcome FROM evidence.submission_request WHERE document_id = 'doc-a'`,
  );
  expect(recorded.rows[0]?.outcome).toBe("recorded");
}

it("records a DWG with its image and later versions, and reads the history, the image and the file", async () => {
  const api = await start();
  const first = await api.create("tlocrt.dwg", DWG, PDF);
  expect(first.status).toBe(200);
  const created = await drawingOf(first);
  expect(created).toMatchObject({
    created: true,
    drawing: {
      title: "Tlocrt prizemlja",
      versions: [
        {
          version: 1,
          summary: null,
          authorId: ANA_ID,
          file: {
            fileName: "tlocrt.dwg",
            mediaType: "image/vnd.dwg",
            byteSize: DWG.length,
            sha256: sha256(DWG),
          },
          preview: { mediaType: "application/pdf", sha256: sha256(PDF), sameAsFile: false },
        },
      ],
    },
  });
  const again = await drawingOf(
    await api.create("tlocrt.dwg", DWG, PDF, "ana", { title: "Drugi naslov" }),
  );
  expect(again).toMatchObject({
    created: false,
    drawing: { drawingId: created.drawing.drawingId, title: "Tlocrt prizemlja" },
  });

  const id = created.drawing.drawingId;
  const second = await api.next(id, 1, DWG_2);
  expect(second.status).toBe(200);
  const history = await drawingOf(second);
  expect(history.drawing.versions.map((version) => [version.version, version.summary])).toEqual([
    [2, "Dodani prozori na sjevernom zidu."],
    [1, null],
  ]);
  expect((await drawingOf(await api.next(id, 1, DWG_2))).created).toBe(false);
  const stale = await api.next(id, 1, DWG);
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({ code: "conflict" });

  const v1 = created.drawing.versions[0]!.versionId;
  expect((await api.preview(v1, "vesna")).status).toBe(404);
  expect((await api.file(v1, "vesna")).status).toBe(404);
  expect(await (await api.teacher("vesna")).json()).toEqual({ drawings: [] });
  await saveDrawingWork(api.base, "1".repeat(64));
  await submitDrawingWork(api.base);

  const v2 = history.drawing.versions[0]!.versionId;
  expect((await api.file(v1, "vesna")).status).toBe(404);
  for (const [who, version, bytes] of [
    ["ana", v1, DWG],
    ["vesna", v2, DWG_2],
  ] as const) {
    const preview = await api.preview(version, who);
    expect(preview.status).toBe(200);
    expect(preview.headers.get("cache-control")).toBe("no-store");
    expect(((await preview.json()) as { previewBase64: string }).previewBase64).toBe(b64(PDF));
    const file = await api.file(version, who);
    expect(file.status).toBe(200);
    expect(((await file.json()) as { contentBase64: string }).contentBase64).toBe(b64(bytes));
  }
  const list = await api.teacher("vesna");
  expect(list.status).toBe(200);
  expect(await list.json()).toMatchObject({
    drawings: [{ drawingId: id, versions: [{ version: 2 }] }],
  });
  const evidence = await api.base.query<{ version: number; sha256: string; principalId: string }>(
    'SELECT version, sha256, principal_id AS "principalId" FROM evidence.work_drawing_record ORDER BY version',
  );
  expect(evidence.rows).toEqual([
    { version: 1, sha256: sha256(DWG), principalId: ANA_ID },
    { version: 2, sha256: sha256(DWG_2), principalId: ANA_ID },
  ]);

  const returned = await api.base.query<{ outcome: string }>(
    `SELECT pg_temp.ask('vesna', $$ SELECT outcome FROM app.return_work_for_revision('doc-a', 'Doradi.', NULL) $$) AS outcome`,
  );
  expect(returned.rows[0]?.outcome).toBe("returned");
  const pending = await api.next(
    id,
    2,
    Buffer.from("AC1032\0\0izmisljena privatna dorada", "latin1"),
  );
  expect(pending.status).toBe(200);
  const v3 = (await drawingOf(pending)).drawing.versions[0]!.versionId;
  expect((await api.file(v2, "vesna")).status).toBe(200);
  expect((await api.file(v3, "vesna")).status).toBe(404);
  expect(await (await api.teacher("vesna")).json()).toMatchObject({
    drawings: [{ drawingId: id, versions: [{ versionId: v2 }] }],
  });
});

it("stores an SVG only sanitized and a PNG without its metadata, each its own image", async () => {
  const api = await start();
  const svg = await drawingOf(await api.create("presjek.svg", Buffer.from(SVG), null));
  const svgVersion = svg.drawing.versions[0]!;
  expect(svgVersion.preview).toMatchObject({ mediaType: "image/svg+xml", sameAsFile: true });
  const shown = Buffer.from(
    ((await (await api.preview(svgVersion.versionId, "ana")).json()) as { previewBase64: string })
      .previewBase64,
    "base64",
  ).toString("utf8");
  expect(shown).toContain("<rect");
  expect(shown).not.toContain("script");

  const png = await drawingOf(
    await api.create("skica.png", PNG_WITH_TEXT, null, "ana", { title: "Skica" }),
  );
  const pngVersion = png.drawing.versions[0]!;
  expect(pngVersion.file).toMatchObject({ mediaType: "image/png", sha256: sha256(CLEAN_PNG) });

  const dxf = await drawingOf(
    await api.create("situacija.dxf", DXF, Buffer.from(SVG), "ana", { title: "Situacija" }),
  );
  expect(dxf.drawing.versions[0]).toMatchObject({
    file: { mediaType: "image/vnd.dxf" },
    preview: { mediaType: "image/svg+xml", sameAsFile: false },
  });
  expect((await api.file(pngVersion.versionId, "vesna")).status).toBe(404);
  await saveDrawingWork(api.base, "1".repeat(64));
  await submitDrawingWork(api.base);
  const file = await api.file(pngVersion.versionId, "vesna");
  expect(file.status).toBe(200);
  const stored = Buffer.from(
    ((await file.json()) as { contentBase64: string }).contentBase64,
    "base64",
  );
  expect(stored.equals(CLEAN_PNG)).toBe(true);
});

it("refuses bytes that are not the type of the name, a DWG without an image and a second image", async () => {
  const api = await start();
  expect((await api.create("tlocrt.dwg", PDF, PDF)).status).toBe(422);
  expect((await api.create("tlocrt.dwg", DWG, null)).status).toBe(422);
  expect((await api.create("situacija.dxf", DXF, null)).status).toBe(422);
  expect((await api.create("situacija.dxf", PDF, PDF)).status).toBe(422);
  expect((await api.create("plan.pdf", PDF, PDF)).status).toBe(422);
  expect((await api.create("plan.pdf", DWG, null)).status).toBe(422);
  expect((await api.create("tlocrt.dwg", DWG, DWG)).status).toBe(422);
  expect((await api.create("skica.png", Buffer.from("nije slika, izmisljeno"), null)).status).toBe(
    422,
  );
  expect((await api.create("presjek.svg", Buffer.from("<p>izmišljeno</p>"), null)).status).toBe(
    422,
  );
  expect((await api.create("skica.jpg", CLEAN_PNG, null)).status).toBe(422);
  expect((await api.create("bez-nastavka", DWG, PDF)).status).toBe(422);
  expect((await api.create("../tlocrt.dwg", DWG, PDF)).status).toBe(422);
  expect((await api.create("tlocrt.dwg", DWG, PDF, "ana", { title: "   " })).status).toBe(422);
  expect((await api.create("tlocrt.dwg", DWG, PDF, "ana", { summary: "a\nb" })).status).toBe(422);
  expect(await (await api.mine()).json()).toEqual({ drawings: [] });
  expect((await api.base.query("SELECT 1 FROM evidence.work_drawing_record")).rows).toEqual([]);
});

it("is 404 for anyone without a relation and 401 without a session", async () => {
  const api = await start();
  const created = await drawingOf(await api.create("tlocrt.dwg", DWG, PDF));
  const versionId = created.drawing.versions[0]!.versionId;
  for (const who of ["dora", "petra", "marko"] as const) {
    expect((await api.preview(versionId, who)).status).toBe(404);
    expect((await api.file(versionId, who)).status).toBe(404);
  }
  expect((await api.teacher("dora")).status).toBe(404);
  expect((await api.teacher("petra")).status).toBe(404);
  expect((await api.next(created.drawing.drawingId, 1, DWG_2, "dora")).status).toBe(404);
  expect((await api.next(created.drawing.drawingId, 1, DWG_2, "vesna")).status).toBe(404);
  expect((await api.create("tlocrt.dwg", DWG, PDF, "vesna")).status).toBe(404);
  expect((await api.preview("00000000-0000-4000-8000-00000000ffff", "ana")).status).toBe(404);
  expect((await api.file("nije-id", "ana")).status).toBe(404);
  const anonymous = await fetch(
    `http://127.0.0.1:${running!.port}/api/v1/work-drawing-versions/${versionId}/file`,
  );
  expect(anonymous.status).toBe(401);
});

it("adds nothing while the work has a live submission", async () => {
  const api = await start();
  const created = await drawingOf(await api.create("tlocrt.dwg", DWG, PDF));
  await api.base.exec(`
    SET CONSTRAINTS ALL DEFERRED;
    SET LOCAL ROLE ductus_evidence;
    INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
    VALUES ('doc-a', '00000000-0000-4000-8000-00000000000a', 1, 0, '${ANA_ID}', pg_temp.h('e'));
    INSERT INTO evidence.submission_request (id, institution_id, assignment_id, assignment_version, project_id,
      document_id, principal_id, revision, content_hash, requested_at)
    VALUES ('00000000-0000-4000-8000-0000000000e3', '00000000-0000-4000-8000-00000000000a', '${Z1}', 2,
      'project-a', 'doc-a', '${ANA_ID}', 1, pg_temp.h('e'), clock_timestamp());
    SET CONSTRAINTS ALL IMMEDIATE;
    RESET ROLE;`);
  const locked = await api.next(created.drawing.drawingId, 1, DWG_2);
  expect(locked.status).toBe(409);
  expect(await locked.json()).toMatchObject({ code: "already_submitted" });
  expect((await api.create("plan.pdf", PDF, null)).status).toBe(409);
  expect(await (await api.teacher("vesna")).json()).toEqual({ drawings: [] });
});

it("keeps drawings private during named sharing of text", async () => {
  const api = await start();
  const { drawing } = await drawingOf(await api.create("tlocrt.dwg", DWG, PDF));
  const first = drawing.versions[0]!.versionId;
  await saveDrawingWork(api.base, "1".repeat(64));
  const { drawing: updated } = await drawingOf(await api.next(drawing.drawingId, 1, DWG_2));
  const second = updated.versions[0]!.versionId;
  expect((await api.file(first, "vesna")).status).toBe(404);
  const grant = await api.base.query<{ shareId: string }>(
    `SELECT pg_temp.ask('ana', format('SELECT share_id::text FROM collaboration.share_work_revision(%L, 1, %L, gen_random_uuid())',
       'doc-a', pg_temp.id('vesna'))) AS "shareId"`,
  );
  const shareId = grant.rows[0]?.shareId;
  expect(shareId).toMatch(/^[a-f0-9-]{36}$/u);
  expect(await (await api.teacher("vesna")).json()).toEqual({ drawings: [] });
  expect((await api.file(first, "vesna")).status).toBe(404);
  expect((await api.file(second, "vesna")).status).toBe(404);
  expect((await api.file(first, "marko")).status).toBe(404);
  const revoked = await api.base.query<{ outcome: string }>(
    `SELECT pg_temp.ask('ana', format('SELECT collaboration.revoke_work_revision_share(%L, %L::uuid)',
       'doc-a', $1::text)) AS outcome`,
    [shareId],
  );
  expect(revoked.rows[0]?.outcome).toBe("revoked");
  expect(await (await api.teacher("vesna")).json()).toEqual({ drawings: [] });
  expect((await api.preview(first, "vesna")).status).toBe(404);
  expect((await api.file(first, "ana")).status).toBe(200);
  expect((await api.file(second, "ana")).status).toBe(200);
});

it("keeps the submitted preview bound to its exact drawing version", async () => {
  const api = await start();
  const { drawing } = await drawingOf(await api.create("tlocrt.dwg", DWG, PDF));
  const published = drawing.versions[0]!.versionId;
  await saveDrawingWork(api.base, "1".repeat(64));
  await submitDrawingWork(api.base);
  const returned = await api.base.query<{ outcome: string }>(
    `SELECT pg_temp.ask('vesna', $$ SELECT outcome FROM app.return_work_for_revision('doc-a', 'Doradi.', NULL) $$) AS outcome`,
  );
  expect(returned.rows[0]?.outcome).toBe("returned");
  const otherPreview = Buffer.from("%PDF-1.7\n%drugi izmisljeni prikaz\n%%EOF\n", "latin1");
  const created = await api.create("tlocrt.dwg", DWG, otherPreview);
  expect(created.status).toBe(200);
  const { drawing: privateDrawing } = await drawingOf(created);
  const unpublished = privateDrawing.versions[0]!.versionId;
  expect(unpublished).not.toBe(published);

  expect(await (await api.teacher("vesna")).json()).toMatchObject({
    drawings: [{ versions: [{ versionId: published }] }],
  });
  const preview = await api.preview(published, "vesna");
  expect(preview.status).toBe(200);
  expect(await preview.json()).toMatchObject({ previewBase64: b64(PDF) });
  expect((await api.preview(unpublished, "vesna")).status).toBe(404);
  expect((await api.preview(unpublished, "ana")).status).toBe(200);
});

it("R-11: places each version after the last segment received before it, for both readers alike", async () => {
  const api = await start();
  expect(await (await api.places("ana")).json()).toEqual({ drawingVersions: [] });
  const { drawing } = await drawingOf(await api.create("tlocrt.dwg", DWG, PDF));
  const { drawing: early } = await drawingOf(
    await api.create(
      "detalj.dwg",
      Buffer.from("AC1032\0\0izmisljeni detalj", "latin1"),
      PDF,
      "ana",
      {
        title: "Detalj",
      },
    ),
  );
  // Everything here is one transaction, whose now() stands still: the first
  // version is moved a minute back, and the segment stands between the two.
  await api.base.exec(`
    SET LOCAL session_replication_role = replica;
    UPDATE evidence.work_drawing_record SET recorded_at = recorded_at - CASE
      WHEN drawing_id = '${early.drawingId}' THEN interval '3 minutes' ELSE interval '2 minutes' END;
    SET LOCAL session_replication_role = origin;`);
  const segmentHash = "1".repeat(64);
  await saveDrawingWork(api.base, segmentHash);
  await api.base.exec(`
    SET LOCAL session_replication_role = replica;
    UPDATE evidence.receipt SET created_at = created_at - interval '1 minute' WHERE segment_id = 'seg-1';
    SET LOCAL session_replication_role = origin;`);
  const second = await drawingOf(await api.next(drawing.drawingId, 1, DWG_2));

  const shown = { mediaType: "application/pdf", byteSize: PDF.length, sha256: sha256(PDF) };
  const same = { drawingId: drawing.drawingId, title: "Tlocrt prizemlja", preview: shown };
  const expected = {
    drawingVersions: [
      {
        drawingId: early.drawingId,
        title: "Detalj",
        preview: shown,
        afterSegmentHash: null,
        versionId: early.versions[0]!.versionId,
        version: 1,
        summary: null,
      },
      {
        ...same,
        afterSegmentHash: null,
        versionId: drawing.versions[0]!.versionId,
        version: 1,
        summary: null,
      },
      {
        ...same,
        afterSegmentHash: segmentHash,
        versionId: second.drawing.versions[0]!.versionId,
        version: 2,
        summary: "Dodani prozori na sjevernom zidu.",
      },
    ],
  };
  expect((await api.places("vesna")).status).toBe(404);
  expect(await (await api.places("ana")).json()).toEqual(expected);
  await submitDrawingWork(api.base);
  for (const who of ["ana", "vesna"] as const) {
    const got = await api.places(who);
    expect(got.status).toBe(200);
    expect(got.headers.get("cache-control")).toBe("no-store");
    expect(await got.json()).toEqual({
      drawingVersions:
        who === "ana"
          ? expected.drawingVersions
          : [expected.drawingVersions[0], expected.drawingVersions[2]],
    });
  }
  for (const who of ["dora", "petra", "marko"] as const) {
    expect((await api.places(who)).status).toBe(404);
  }
  expect((await api.places("ana", "nepoznat-rad")).status).toBe(404);
  // The recorded withdrawal is the visibility boundary; signing is covered separately.
  await api.base.exec(`
    SET LOCAL session_replication_role = replica;
    SET LOCAL ROLE ductus_evidence;
    INSERT INTO evidence.submission_withdrawal
      (id,submission_id,institution_id,principal_id,assignment_id,withdrawn_at,due_at,key_id,key_version,
       signed_at,receipt_payload,payload_digest_sha256)
    SELECT gen_random_uuid(),s.id,s.institution_id,s.principal_id,s.assignment_id,clock_timestamp(),
           clock_timestamp()+interval '1 day','fixture','1',clock_timestamp(),'withdrawn',pg_temp.sha('withdrawn')
      FROM evidence.submission s WHERE s.revision=1;
    RESET ROLE;
    SET LOCAL session_replication_role = origin;
  `);
  expect((await api.places("vesna")).status).toBe(404);
  expect(await (await api.teacher("vesna")).json()).toEqual({ drawings: [] });
  expect((await api.file(second.drawing.versions[0]!.versionId, "vesna")).status).toBe(404);
  expect(await (await api.places("ana")).json()).toEqual(expected);
});
