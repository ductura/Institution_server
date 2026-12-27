// POST /api/v1/works/{documentId}/imports/preview (work.imports.preview.post,
// UVOZ-DOCX-FUSNOTE-SRV) on a real server with the real pipeline over a
// scripted transaction: a DOCX as document v4 with its footnote, table and
// omissions, answered in the contract's shape; only the gate is asked and
// nothing is stored. All values are invented.
import { Value } from "@sinclair/typebox/value";
import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ROUTES } from "../../contracts/index.ts";
import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { CEILING_IMPORT_SIZE_LIMITER, createImportRoutesFor } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "A".repeat(43);
const HEAD = '<?xml version="1.0" encoding="UTF-8"?>';
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const CONTRACT = ROUTES.find((route) => route.id === "work.imports.preview.post")!;

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const para = (inner: string) => `<w:p>${inner}</w:p>`;
const tc = (text: string) => `<w:tc>${para(run(text))}</w:tc>`;

const M = 'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"';
const math = (text: string) => `<m:oMath><m:r><m:t>${text}</m:t></m:r></m:oMath>`;

/** A seminar with a footnote, a table and an image. */
function docx(more = ""): string {
  const body =
    para(run("Kompost zrije") + '<w:r><w:footnoteReference w:id="1"/></w:r>' + run(" polako.")) +
    `<w:tbl><w:tr><w:trPr><w:tblHeader/></w:trPr>${tc("Ulaz")}${tc("Masa")}</w:tr><w:tr>${tc("Lišće")}${tc("12 kg")}</w:tr></w:tbl>` +
    para("<w:r><w:drawing/></w:r>") +
    more;
  return Buffer.from(
    zipSync({
      "[Content_Types].xml": strToU8(
        `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
      ),
      "_rels/.rels": strToU8(
        `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
      ),
      "word/_rels/document.xml.rels": strToU8(
        `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="${REL}/footnotes" Target="footnotes.xml"/></Relationships>`,
      ),
      "word/document.xml": strToU8(
        `${HEAD}<w:document ${W} ${M}><w:body>${body}</w:body></w:document>`,
      ),
      "word/footnotes.xml": strToU8(
        `${HEAD}<w:footnotes ${W}><w:footnote w:id="1">${para(run("Izmišljeni izvor."))}</w:footnote></w:footnotes>`,
      ),
    }),
  ).toString("base64");
}

const query = vi.fn<ActorTransaction["query"]>();
const withActor: WithActor = (_token, run) => run({ query: query as ActorTransaction["query"] });
let server: Running;

beforeEach(async () => {
  query.mockReset();
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: createImportRoutesFor({ withActor }, CEILING_IMPORT_SIZE_LIMITER),
  });
});
afterEach(() => server.close());

const url = (work = "izmisljeni-rad", route = "preview") =>
  `http://127.0.0.1:${server.port}/api/v1/works/${work}/imports/${route}`;
const rows = (list: Record<string, unknown>[]) => ({ rows: list, rowCount: list.length });
const send = (
  fileBase64: string,
  headers: Record<string, string> = {},
  work?: string,
  route?: string,
) =>
  fetch(url(work, route), {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      cookie: `__Host-ductus_session=${TOKEN}`,
      ...headers,
    },
    body: JSON.stringify({ fileBase64, fileName: "C:\\Radovi\\Seminar.docx" }),
  });

it("answers the DOCX as document v4 with its footnote, table and omissions, storing nothing", async () => {
  query.mockResolvedValueOnce(rows([{ outcome: "allowed" }]));
  const response = await send(docx());
  expect(response.status).toBe(200);
  const body = (await response.json()) as Record<string, unknown>;
  expect(Value.Check(CONTRACT.responses[0]!.body!, body)).toBe(true);
  expect(body).toMatchObject({
    source: "import",
    evidenceKind: "imported",
    fileFormat: "docx",
    fileName: "Seminar.docx",
    traces: [],
    omitted: [{ omittedKind: "image", count: 1 }],
    content: {
      schemaVersion: 4,
      nodes: [
        {
          type: "paragraph",
          children: [
            { type: "text", text: "Kompost zrije", marks: ["imported"] },
            { type: "footnote", text: "Izmišljeni izvor." },
            { type: "text", text: " polako.", marks: ["imported"] },
          ],
        },
        {
          type: "table",
          rows: [
            ["Ulaz", "Masa"],
            ["Lišće", "12 kg"],
          ],
          header: true,
        },
        { type: "paragraph", children: [] },
      ],
    },
  });
  // Only the gate: no prepare_import, no row of any import.
  expect(query).toHaveBeenCalledTimes(1);
  expect(String(query.mock.calls[0]![0])).toContain("import_gate");
});

it.each(["preview", "preview-images"])(
  "answers underline and equations within the published shape (%s)",
  async (route) => {
    query.mockResolvedValue(rows([{ outcome: "allowed" }]));
    const contract = ROUTES.find((entry) => entry.id === `work.imports.${route}.post`)!;
    const more =
      para('<w:r><w:rPr><w:b/><w:u w:val="single"/></w:rPr><w:t>Podcrtano</w:t></w:r>') +
      para(`${run("Masa ")}${math("m")}${run(" raste.")}`) +
      para(`${run("Prije")}<m:oMathPara>${math("a")}${math("b")}</m:oMathPara>${run("Poslije")}`);
    const response = await send(docx(more), {}, undefined, route);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      content: { nodes: { type: string; children?: unknown[] }[] };
      omitted: unknown[];
    };
    expect(Value.Check(contract.responses[0]!.body!, body)).toBe(true);
    const text = (value: string, ...marks: string[]) => [
      { type: "text", text: value, marks: [...marks, "imported"] },
    ];
    expect(body.content.nodes.slice(3)).toEqual(
      [
        text("Podcrtano", "bold"),
        text("Masa m raste."),
        text("Prije"),
        text("a"),
        text("b"),
        text("Poslije"),
      ].map((children) => ({ type: "paragraph", id: expect.any(String) as string, children })),
    );
    expect(body.omitted).toEqual([
      { omittedKind: "equation", count: 3 },
      { omittedKind: "image", count: 1 },
    ]);
  },
);

it("keeps nothing between two reviews of the same bytes: a new import id and manifest each time", async () => {
  query.mockResolvedValue(rows([{ outcome: "allowed" }]));
  const first = (await (await send(docx())).json()) as Record<string, unknown>;
  const second = (await (await send(docx())).json()) as Record<string, unknown>;
  expect(first.manifestSha256).toMatch(/^[0-9a-f]{64}$/u);
  expect(second.importId).not.toBe(first.importId);
  expect(second.manifestSha256).not.toBe(first.manifestSha256);
  expect(query).toHaveBeenCalledTimes(2);
});

it("refuses a PDF, an ODT and a broken file with 422 invalid_document after the gate", async () => {
  query.mockResolvedValue(rows([{ outcome: "allowed" }]));
  const odt = Buffer.from(
    zipSync({ mimetype: strToU8("application/vnd.oasis.opendocument.text") }, { level: 0 }),
  ).toString("base64");
  for (const file of [
    Buffer.from("%PDF-1.7\n").toString("base64"),
    odt,
    Buffer.from("nije docx").toString("base64"),
  ]) {
    const response = await send(file);
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: "invalid_document" });
  }
});

it("refuses before reading: 403 without import allowed, 404 for another's work, 401 without a session", async () => {
  query.mockResolvedValueOnce(rows([{ outcome: "not_allowed" }]));
  const notAllowed = await send(docx());
  expect(notAllowed.status).toBe(403);
  expect(await notAllowed.json()).toMatchObject({ error: "import_not_allowed" });

  query.mockRejectedValueOnce(Object.assign(new Error("izmišljeno"), { code: "ZD403" }));
  const another = await send(docx(), {}, "tudji-rad");
  expect(another.status).toBe(404);
  expect(await another.json()).toMatchObject({ error: "not_found" });

  const anonymous = await fetch(url(), {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ fileBase64: docx(), fileName: null }),
  });
  expect(anonymous.status).toBe(401);
  expect(query).toHaveBeenCalledTimes(2);
});

it("refuses text that is not standard Base64 and another media type, before the database", async () => {
  const base64 = await send("QUJD\nRA==");
  expect(base64.status).toBe(422);
  const text = await send(docx(), { "content-type": "text/plain" });
  expect(text.status).toBe(415);
  expect(query).not.toHaveBeenCalled();
});
