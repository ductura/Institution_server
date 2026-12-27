// ED-POB-120-SRV: the preview with lists answers document v5: the level, the marker and the first
// number of a list as Word shows them, beside the pictures of the preview with images. Invented
// values only.
import { Value } from "@sinclair/typebox/value";
import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ROUTES } from "../../contracts/index.ts";
import type { ActorTransaction, WithActor } from "../../database/index.ts";
import type { ImportImageStore } from "../attachments/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { CEILING_IMPORT_SIZE_LIMITER, createImportRoutesFor } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "A".repeat(43);
const HEAD = '<?xml version="1.0" encoding="UTF-8"?>';
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const NS =
  'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const CONTRACT = ROUTES.find((route) => route.id === "work.imports.preview-lists.post")!;
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAANSURBVBhXY2BgYGAAAAAFAAGKM+MAAAAAAElFTkSuQmCC",
  "base64",
);
const STORED = {
  attachmentId: "22222222-2222-4222-8222-222222222222",
  attachmentSha256: "b".repeat(64),
};

const item = (level: number, run: string) =>
  `<w:p><w:pPr><w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="1"/></w:numPr></w:pPr>${run}</w:p>`;
const MATH = "<m:oMath><m:r><m:t>x</m:t></m:r></m:oMath>";
const lvl = (level: number, format: string, text: string, start: number) =>
  `<w:lvl w:ilvl="${level}"><w:start w:val="${start}"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/></w:lvl>`;

const docx = () =>
  Buffer.from(
    zipSync({
      "[Content_Types].xml": strToU8(
        `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
      ),
      "_rels/.rels": strToU8(
        `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
      ),
      "word/_rels/document.xml.rels": strToU8(
        `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId7" Type="${REL}/image" Target="media/a.png"/><Relationship Id="rId8" Type="${REL}/numbering" Target="numbering.xml"/></Relationships>`,
      ),
      "word/document.xml": strToU8(
        `${HEAD}<w:document ${W} ${NS}><w:body>${item(0, '<w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t>Prva</w:t></w:r>')}${item(3, `<w:r><w:t>Druga </w:t></w:r>${MATH}`)}<w:p><m:oMathPara>${MATH}</m:oMathPara></w:p><w:p><w:r><w:t>Tekst</w:t></w:r><w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="1"/><wp:docPr id="1" name="s" descr="Hrpa lišća"/><a:graphic><a:graphicData><a:blip r:embed="rId7"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p></w:body></w:document>`,
      ),
      "word/numbering.xml": strToU8(
        `${HEAD}<w:numbering ${W}><w:abstractNum w:abstractNumId="0">${lvl(0, "upperRoman", "%1.", 4)}${lvl(3, "bullet", "–", 1)}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`,
      ),
      "word/media/a.png": PNG,
    }),
  ).toString("base64");

const query = vi.fn<ActorTransaction["query"]>();
const withActor: WithActor = (_token, run) => run({ query: query as ActorTransaction["query"] });
const store = vi.fn<ImportImageStore>();
let server: Running;

beforeEach(async () => {
  query.mockReset().mockResolvedValue({ rows: [{ outcome: "allowed" }], rowCount: 1 });
  store.mockReset();
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: createImportRoutesFor({ withActor }, CEILING_IMPORT_SIZE_LIMITER, store),
  });
});
afterEach(() => server.close());

const send = (work = "izmisljeni-rad") =>
  fetch(`http://127.0.0.1:${server.port}/api/v1/works/${work}/imports/preview-lists`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      cookie: `__Host-ductus_session=${TOKEN}`,
    },
    body: JSON.stringify({ fileBase64: docx(), fileName: "Seminar.docx" }),
  });

type Preview = {
  omitted: unknown[];
  content: { schemaVersion: number; nodes: Record<string, unknown>[] };
};

it("answers document v5 with the level, marker and first number of a list", async () => {
  store.mockResolvedValue(STORED);
  const response = await send();
  expect(response.status).toBe(200);
  const body = (await response.json()) as Preview;
  expect(Value.Check(CONTRACT.responses[0]!.body!, body)).toBe(true);
  expect(body.content.schemaVersion).toBe(5);
  expect(body.content.nodes).toMatchObject([
    { type: "orderedItem", listStyle: "upperRomanDot", start: 4 },
    { type: "bulletItem", level: 3, listStyle: "dash" },
    { type: "formula" },
    { type: "paragraph" },
    { type: "image", ...STORED },
  ]);
  const [first, second] = body.content.nodes.map((node) => JSON.stringify(node));
  expect(first).toContain("underline");
  expect(second).toContain("inlineFormula");
  expect(body.omitted).toEqual([]);
  expect(store.mock.calls[0]!.slice(0, 2)).toEqual([TOKEN, "izmisljeni-rad"]);
});

it("stores no picture for a work the gate refuses and answers 403", async () => {
  query.mockReset().mockResolvedValue({ rows: [{ outcome: "not_allowed" }], rowCount: 1 });
  expect((await send()).status).toBe(403);
  expect(store).not.toHaveBeenCalled();
});

it("answers 503 when the store fails", async () => {
  store.mockRejectedValue(new Error("izmišljena greška pohrane"));
  expect((await send()).status).toBe(503);
});
