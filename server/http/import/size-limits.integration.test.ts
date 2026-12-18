// UVOZ-VECI-PROJEKTNI-SRV: the faculty's size limit per work type on the real
// import and image routes over a scripted transaction: exactly the limit
// passes, one byte more is 413 body_too_large; the gate still comes first, so
// another's work is 404 and costs no read of the limit; a failed read is 503.
// The slug and work type are read by the real context reader. All values are
// invented.
import { strToU8, zipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { createImportSizeContextReader } from "../../database/index.ts";
import { readImportSizeSetting } from "../../import/index.ts";
import { createAttachmentRoutes } from "../attachments/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createImportRoutesFor, createImportSizeLimiter, type ImportSizeLimiter } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "A".repeat(43);
const AT = new Date("2026-12-18T09:00:00.000Z");
const ASSIGNMENT = "0b5c2a7e-3f1d-4c8e-9a6b-1d2e3f4a5b6c";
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
      `${HEAD}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Izmišljeni projektni rad.</w:t></w:r></w:p></w:body></w:document>`,
    ),
  }),
);
/** Invented bytes: the route checks only the size; the image itself is read by the service. */
const PNG = Buffer.alloc(96, 7);

/** An invented faculty: essays take exactly the DOCX above, images exactly the PNG. */
function limiter(
  withActor: WithActor,
  documentBytes: number,
  imageBytes: number,
): ImportSizeLimiter {
  const setting = readImportSizeSetting({
    format: "ductura-faculty-import-limits-v1",
    document: { defaultBytes: null, byWorkType: { essay: documentBytes } },
    image: { defaultBytes: null, byWorkType: { essay: imageBytes } },
  });
  return createImportSizeLimiter(createImportSizeContextReader(withActor), (slug) => {
    expect(slug).toBe("fak-izmisljeni");
    return setting;
  });
}

const query = vi.fn<ActorTransaction["query"]>();
const withActor: WithActor = (_token, run) => run({ query: query as ActorTransaction["query"] });
const rows = (list: Record<string, unknown>[]) => ({ rows: list, rowCount: list.length });
const ESSAY = rows([{ slug: "fak-izmisljeni", workType: "essay" }]);
let server: Running | undefined;

afterEach(async () => {
  query.mockReset();
  await server?.close();
  server = undefined;
});

async function serveImports(documentBytes: number) {
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: createImportRoutesFor({ withActor }, limiter(withActor, documentBytes, PNG.length)),
  });
  const running = server;
  return (path = "imports") =>
    fetch(`http://127.0.0.1:${running.port}/api/v1/works/izmisljeni-rad/${path}`, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "content-type": "application/json",
        cookie: `__Host-ductus_session=${TOKEN}`,
      },
      body: JSON.stringify({ fileBase64: DOCX.toString("base64"), fileName: "Projekt.docx" }),
    });
}

describe("a document import under the faculty's limit for the work type", () => {
  it("takes a file of exactly the limit", async () => {
    const upload = await serveImports(DOCX.length);
    query
      .mockResolvedValueOnce(rows([{ outcome: "allowed" }]))
      .mockResolvedValueOnce(ESSAY)
      .mockResolvedValueOnce(rows([{ outcome: "prepared", baseRevision: "1", preparedAt: AT }]));
    const response = await upload();
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ rawByteLength: DOCX.length });
    expect(query.mock.calls[1]![1]).toEqual(["izmisljeni-rad"]);
  });

  it.each(["imports", "imports/preview"])(
    "refuses one byte above the limit with 413 on %s, before reading or storing",
    async (path) => {
      const upload = await serveImports(DOCX.length - 1);
      query.mockResolvedValueOnce(rows([{ outcome: "allowed" }])).mockResolvedValueOnce(ESSAY);
      const response = await upload(path);
      expect(response.status).toBe(413);
      expect(await response.json()).toMatchObject({ error: "body_too_large" });
      expect(query).toHaveBeenCalledTimes(2);
    },
  );

  it("asks the gate first: another's work is 404 and its limit is never read", async () => {
    const upload = await serveImports(1);
    query.mockRejectedValueOnce(Object.assign(new Error("not found"), { code: "ZD403" }));
    const response = await upload();
    expect(response.status).toBe(404);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("is 503 when the limit cannot be read", async () => {
    const upload = await serveImports(DOCX.length);
    query
      .mockResolvedValueOnce(rows([{ outcome: "allowed" }]))
      .mockRejectedValueOnce(new Error("connection lost"));
    const response = await upload();
    expect(response.status).toBe(503);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("is 503 for a row of an unexpected shape, never a guessed limit", async () => {
    const upload = await serveImports(DOCX.length);
    query
      .mockResolvedValueOnce(rows([{ outcome: "allowed" }]))
      .mockResolvedValueOnce(rows([{ slug: 7, workType: "essay" }]));
    expect((await upload()).status).toBe(503);
  });
});

describe("an image under the faculty's limit for the work type", () => {
  async function serveImages(imageBytes: number) {
    const upload = vi.fn(async () => ({ status: "ok" as const, body: { id: ASSIGNMENT } }));
    const attachments = { upload, read: vi.fn() } as unknown as Parameters<
      typeof createAttachmentRoutes
    >[0];
    const currentActor = async () => ({ userId: ASSIGNMENT, institutionId: ASSIGNMENT });
    server = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: createAttachmentRoutes(
        attachments,
        {
          currentActor,
          currentActorWithInstitution: async () => ({
            ...(await currentActor()),
            institutionSlug: "fak-izmisljeni",
          }),
        },
        limiter(withActor, DOCX.length, imageBytes),
      ),
    });
    const response = await fetch(
      `http://127.0.0.1:${server.port}/api/v1/student/assignments/${ASSIGNMENT}/attachments`,
      {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/json",
          cookie: `__Host-ductus_session=${TOKEN}`,
        },
        body: JSON.stringify({ imageBase64: PNG.toString("base64") }),
      },
    );
    return { response, upload };
  }

  it("takes an image of exactly the limit", async () => {
    query.mockResolvedValueOnce(ESSAY);
    const { response, upload } = await serveImages(PNG.length);
    expect(response.status).toBe(200);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]![1]).toEqual([ASSIGNMENT]);
  });

  it("refuses one byte above the limit with 413 and stores nothing", async () => {
    query.mockResolvedValueOnce(ESSAY);
    const { response, upload } = await serveImages(PNG.length - 1);
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error: "body_too_large" });
    expect(upload).not.toHaveBeenCalled();
  });
});
