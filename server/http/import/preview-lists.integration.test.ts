// ED-POB-120-SRV: the preview with lists answers document v5: the level, the marker and the first
// number of a list as Word shows them, beside the pictures of the preview with images. Invented
// values only.
import { Value } from "@sinclair/typebox/value";
import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { errorBody, MAX_IMPORT_RAW_BYTES, ROUTES } from "../../contracts/index.ts";
import type { ActorTransaction, WithActor } from "../../database/index.ts";
import type { ImportImageStore } from "../attachments/index.ts";
import {
  createAccountRateLimiter,
  createDatabases,
  createLayers,
  readRateLimitConfig,
  startServer,
  type Running,
} from "../index.ts";

import { CEILING_IMPORT_SIZE_LIMITER, createImportRoutesFor } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "A".repeat(43);
const HEAD = '<?xml version="1.0" encoding="UTF-8"?>';
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const NS =
  'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const CONTRACT = ROUTES.find((route) => route.id === "work.imports.preview-lists.post")!;
const REVIEW = ROUTES.find((route) => route.id === "work.imports.review.post")!;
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

const docx = (more = "", parts: Record<string, Uint8Array> = {}) =>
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
        `${HEAD}<w:document ${W} ${NS}><w:body>${item(0, '<w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t>Prva</w:t></w:r>')}${item(3, `<w:r><w:t>Druga </w:t></w:r>${MATH}`)}<w:p><m:oMathPara>${MATH}</m:oMathPara></w:p><w:p><w:r><w:t>Tekst</w:t></w:r><w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="1"/><wp:docPr id="1" name="s" descr="Hrpa lišća"/><a:graphic><a:graphicData><a:blip r:embed="rId7"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>${more}</w:body></w:document>`,
      ),
      "word/numbering.xml": strToU8(
        `${HEAD}<w:numbering ${W}><w:abstractNum w:abstractNumId="0">${lvl(0, "upperRoman", "%1.", 4)}${lvl(3, "bullet", "–", 1)}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`,
      ),
      "word/media/a.png": PNG,
      ...parts,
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

/** What a request sends in place of a valid body and its headers. */
type Changed = { body?: string; headers?: Record<string, string> };

const send = (route = "preview-lists", fileBase64 = docx(), changed: Changed = {}) =>
  fetch(`http://127.0.0.1:${server.port}/api/v1/works/izmisljeni-rad/imports/${route}`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      cookie: `__Host-ductus_session=${TOKEN}`,
      ...changed.headers,
    },
    body: changed.body ?? JSON.stringify({ fileBase64, fileName: "Seminar.docx" }),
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

// UVOZ-PREGLED-BEZ-SLIKA-SRV: the review before the student decides writes nothing.
const NOTES = {
  "word/_rels/document.xml.rels": strToU8(
    `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId5" Type="${REL}/footnotes" Target="footnotes.xml"/><Relationship Id="rId7" Type="${REL}/image" Target="media/a.png"/><Relationship Id="rId8" Type="${REL}/numbering" Target="numbering.xml"/></Relationships>`,
  ),
  "word/footnotes.xml": strToU8(
    `${HEAD}<w:footnotes ${W}><w:footnote w:id="1"><w:p><w:r><w:t>Bilješka</w:t></w:r></w:p></w:footnote></w:footnotes>`,
  ),
};
const styled = (style: string, run: string) =>
  `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr>${run}</w:p>`;
const text = (value: string, marks = "") => `<w:r><w:rPr>${marks}</w:rPr><w:t>${value}</w:t></w:r>`;
const EVERY_ELEMENT = [
  styled("Heading1", text("Prvi")),
  styled("Heading2", text("Drugi")),
  styled("Heading3", text("Treći")),
  styled("Quote", text("Navod")),
  `<w:p>${text("Oznake", "<w:b/><w:i/>")}<w:r><w:footnoteReference w:id="1"/></w:r></w:p>`,
  `<w:tbl><w:tr><w:tc><w:p>${text("A")}</w:p></w:tc><w:tc><w:p>${text("B")}</w:p></w:tc></w:tr></w:tbl>`,
].join("");

it("answers the review without a stored picture and counts it as left out", async () => {
  store.mockResolvedValue(STORED);
  const response = await send("review");
  expect(response.status).toBe(200);
  const body = (await response.json()) as Preview;
  expect(body.content.nodes.map((node) => node.type)).toEqual([
    "orderedItem",
    "bulletItem",
    "formula",
    "paragraph",
  ]);
  expect(body.omitted).toEqual([{ omittedKind: "image", count: 1 }]);
  expect(store).not.toHaveBeenCalled();
  // The one statement of the database is the gate, which only reads.
  expect(query).toHaveBeenCalledTimes(1);
  expect(query.mock.calls[0]![0]).toContain("import_gate");
});

it("gives every element the import reads in the published shape", async () => {
  const response = await send("review", docx(EVERY_ELEMENT, NOTES));
  expect(response.status).toBe(200);
  const body = (await response.json()) as Preview;
  expect(Value.Check(REVIEW.responses[0]!.body!, body)).toBe(true);
  expect(body.content.nodes.map((node) => node.type)).toEqual([
    "orderedItem",
    "bulletItem",
    "formula",
    "paragraph",
    "heading",
    "heading",
    "heading",
    "quote",
    "paragraph",
    "table",
  ]);
  const content = JSON.stringify(body.content);
  for (const part of ["underline", "bold", "italic", "imported", "inlineFormula", "footnote"]) {
    expect(content).toContain(`"${part}"`);
  }
});

// UVOZ-IZOSTAVLJENO-SRV: only the review names the formatting the content leaves out.
it("lists the formatting left out on the review alone, outside the manifest", async () => {
  const lost = `<w:p><w:pPr><w:jc w:val="distribute"/></w:pPr>${text("Precrtano", "<w:dstrike/>")}<w:r><w:sym w:font="Symbol" w:char="F061"/></w:r></w:p>`;
  type Review = Preview & { formattingOmitted?: unknown };
  const review = (await (await send("review", docx(lost))).json()) as Review;
  expect(review.formattingOmitted).toEqual([
    { kind: "alignment", count: 1 },
    { kind: "strikethrough", count: 1 },
    { kind: "symbol", count: 1 },
  ]);
  expect(review.omitted).toEqual([{ omittedKind: "image", count: 1 }]);
  expect(Value.Check(REVIEW.responses[0]!.body!, review)).toBe(true);
  for (const route of ["preview", "preview-images", "preview-lists"]) {
    const other = await send(route, docx(lost));
    expect(other.status).toBe(200);
    expect(await other.json()).not.toHaveProperty("formattingOmitted");
  }
  const none = (await (await send("review")).json()) as Review;
  expect(none.formattingOmitted).toEqual([]);
});

it.each(["not_allowed", "not_found", "unauthenticated"])(
  "refuses the review as the preview with lists when the gate answers %s",
  async (outcome) => {
    query.mockReset().mockResolvedValue({ rows: [{ outcome }], rowCount: 1 });
    const [review, preview] = [await send("review"), await send()];
    expect(review.status).toBe(preview.status);
    expect(review.status).toBeGreaterThanOrEqual(401);
    expect(((await review.json()) as { error: string }).error).toBe(
      ((await preview.json()) as { error: string }).error,
    );
  },
);

it("holds the file limits of the preview with lists", async () => {
  expect(REVIEW.request).toEqual(CONTRACT.request);
  expect(REVIEW.errors).toEqual(CONTRACT.errors);
  const above = Buffer.alloc(MAX_IMPORT_RAW_BYTES + 1).toString("base64");
  for (const route of ["review", "preview-lists"]) {
    expect((await send(route, above)).status).toBe(413);
    expect((await send(route, Buffer.from("%PDF-1.7").toString("base64"))).status).toBe(422);
  }
});

const answers = (outcome: string) => () =>
  query.mockReset().mockResolvedValue({ rows: [{ outcome }], rowCount: 1 });
const fails = (code: string) => () =>
  query.mockReset().mockRejectedValue(Object.assign(new Error("izmišljena greška"), { code }));
const NOTHING = () => undefined;
const headers = (changed: Record<string, string>): Changed => ({ headers: changed });
const upload = (bytes: Uint8Array): Changed => ({
  body: JSON.stringify({ fileBase64: Buffer.from(bytes).toString("base64"), fileName: null }),
});

describe.each([
  { route: "preview-lists", contract: CONTRACT },
  { route: "review", contract: REVIEW },
])("every refusal of $route has the published body", ({ route, contract }) => {
  it.each<[string, number, string, () => unknown, Changed]>([
    ["no session", 401, "unauthorized", NOTHING, headers({ cookie: "" })],
    ["another origin", 403, "origin_mismatch", NOTHING, headers({ origin: "https://x.invalid" })],
    ["a submitted work", 403, "import_not_allowed", answers("not_allowed"), {}],
    ["another's work", 404, "not_found", fails("ZD403"), {}],
    [
      "a large file",
      413,
      "body_too_large",
      NOTHING,
      upload(Buffer.alloc(MAX_IMPORT_RAW_BYTES + 1)),
    ],
    [
      "another media type",
      415,
      "unsupported_media_type",
      NOTHING,
      headers({ "content-type": "text/plain" }),
    ],
    ["a body that is not JSON", 400, "invalid_json", NOTHING, { body: "{" }],
    ["a body of another shape", 422, "invalid_input", NOTHING, { body: '{"fileName":null}' }],
    ["a file that is no DOCX", 422, "invalid_document", NOTHING, upload(Buffer.from("%PDF-1.7"))],
    ["a database that fails", 503, "unavailable", fails("08006"), {}],
  ])("%s: %i %s", async (_name, status, code, arrange, changed) => {
    arrange();
    const response = await send(route, undefined, changed);
    const body = (await response.json()) as { error: string };
    expect([response.status, body.error]).toEqual([status, code]);
    const published = contract.errors.find((e) => e.status === status && e.code === code);
    expect(published).toBeDefined();
    const schema = published!.body ?? errorBody(code, status);
    expect(typeof schema === "object" && Value.Check(schema, body)).toBe(true);
    expect(store).not.toHaveBeenCalled();
  });
});

it("counts the requests of an account on both previews by the same limit", async () => {
  await server.close();
  const { limits } = readRateLimitConfig({
    ["DUCTURA_RATE_LIMIT_DEFAULT_PER_ACCOUNT"]: "2",
  });
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: createAccountRateLimiter(
      limits,
      {
        currentActor: async () => ({ userId: "demo-a", institutionId: "demo-faculty" }),
        currentActorWithInstitution: async () => ({
          userId: null,
          institutionId: null,
          institutionSlug: null,
        }),
      },
      () => 0,
    )(createImportRoutesFor({ withActor }, CEILING_IMPORT_SIZE_LIMITER, store)),
  });
  const statuses = async (route: string) => {
    const list: number[] = [];
    for (let n = 0; n < 12; n += 1) list.push((await send(route)).status);
    return list;
  };
  store.mockResolvedValue(STORED);
  const existing = await statuses("preview-lists");
  expect(existing).toContain(200);
  expect(existing).toContain(429);
  expect(await statuses("review")).toEqual(existing);
});

// The answers have a closed shape that the server does not check when it sends them: every
// formatting the import reads or counts is here, so a form the contract lacks cannot slip in.
const formed = (pPr: string, run: string) => `<w:p><w:pPr>${pPr}</w:pPr>${run}</w:p>`;
const EVERY_FORM = [
  text("Precrtano", "<w:strike/>"),
  text("Dvostruko", "<w:dstrike/>"),
  text("Eksponent", '<w:vertAlign w:val="superscript"/>'),
  text("Indeks", '<w:vertAlign w:val="subscript"/>'),
  text("Crta", '<w:u w:val="single"/>'),
  text("Kapitalke", "<w:smallCaps/>"),
  text("Boja", '<w:color w:val="1849DC"/>'),
  text("Razmak", '<w:spacing w:val="20"/>'),
  text("Marker", '<w:highlight w:val="yellow"/>'),
].join("");
const EVERY_LAYOUT = [
  formed('<w:jc w:val="center"/>', EVERY_FORM),
  formed('<w:jc w:val="right"/><w:ind w:left="720"/>', text("Desno")),
  formed('<w:jc w:val="both"/>', text("Obostrano")),
  formed('<w:pStyle w:val="Heading1"/><w:jc w:val="center"/>', EVERY_FORM),
  formed('<w:pStyle w:val="Quote"/><w:ind w:left="720"/>', EVERY_FORM),
  formed('<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>', EVERY_FORM),
  `<w:tbl><w:tr><w:tc>${formed('<w:jc w:val="center"/>', EVERY_FORM)}</w:tc></w:tr></w:tbl>`,
].join("");

it.each([
  ["preview-lists", CONTRACT],
  ["review", REVIEW],
] as const)(
  "answers %s of a document with every form in the published shape",
  async (route, of) => {
    store.mockResolvedValue(STORED);
    const response = await send(route, docx(EVERY_LAYOUT, NOTES));
    expect(response.status).toBe(200);
    const body = (await response.json()) as Preview & {
      formattingOmitted?: { kind: string; count: number }[];
    };
    expect(Value.Check(of.responses[0]!.body!, body)).toBe(true);
    const content = JSON.stringify(body.content);
    expect(content).not.toMatch(
      /"(strike|sup|sub|smallCaps|textColor|letterSpacing|highlight)"|"indent"/u,
    );
    // A picture has an `align` of its own in the contract.
    expect(
      body.content.nodes.filter((node) => node["type"] !== "image" && "align" in node),
    ).toEqual([]);
    expect(content).toContain('"underline"');
    if (route === "review") {
      expect(body.formattingOmitted!.map(({ kind }) => kind)).toEqual(
        expect.arrayContaining([
          "alignment",
          "caps",
          "color",
          "highlight",
          "indent",
          "strikethrough",
          "subscript",
          "superscript",
        ]),
      );
    }
  },
);

// ED-POB-36-SRV: the comments go to the student who sent the file, in the answers to the file alone.
describe("the comments of the DOCX", () => {
  const AUTHOR = "Izmišljena Osoba";
  const COMMENTED = docx(
    `<w:p><w:commentRangeStart w:id="1"/>${text("Rečenica")}<w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r></w:p>`,
    {
      "word/_rels/document.xml.rels": strToU8(
        `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId5" Type="${REL}/comments" Target="comments.xml"/><Relationship Id="rId7" Type="${REL}/image" Target="media/a.png"/><Relationship Id="rId8" Type="${REL}/numbering" Target="numbering.xml"/></Relationships>`,
      ),
      "word/comments.xml": strToU8(
        `${HEAD}<w:comments ${W}><w:comment w:id="1" w:author="${AUTHOR}" w:initials="IOX" w:date="2026-03-04T05:06:07Z"><w:p>${text("Pojasni ovo.")}</w:p></w:comment></w:comments>`,
      ),
    },
  );
  const COMMENTING = [
    "review",
    "preview-lists",
    "review-full",
    "preview-full",
    "review-cited",
    "preview-cited",
    "review-file",
    "preview-file",
  ];
  type Commented = Preview & { comments?: { nodeId: string }[]; commentsUnread?: unknown };

  it("come with the id of their block in the same answer and are not stored", async () => {
    store.mockResolvedValue(STORED);
    for (const [route, contract] of [
      ["review", REVIEW],
      ["preview-lists", CONTRACT],
      ["review-full", ROUTES.find(({ id }) => id === "work.imports.review-full.post")!],
      ["preview-full", ROUTES.find(({ id }) => id === "work.imports.preview-full.post")!],
      ["review-cited", ROUTES.find(({ id }) => id === "work.imports.review-cited.post")!],
      ["preview-cited", ROUTES.find(({ id }) => id === "work.imports.preview-cited.post")!],
      ["review-file", ROUTES.find(({ id }) => id === "work.imports.review-file.post")!],
      ["preview-file", ROUTES.find(({ id }) => id === "work.imports.preview-file.post")!],
    ] as const) {
      query.mockClear();
      const body = (await (await send(route, COMMENTED)).json()) as Commented;
      expect(Value.Check(contract.responses[0]!.body!, body)).toBe(true);
      const block = body.content.nodes.find((node) => JSON.stringify(node).includes("Rečenica"))!;
      expect(body.comments).toEqual([
        { nodeId: block.id, quote: "Rečenica", text: "Pojasni ovo.", shortened: false },
      ]);
      expect(body.commentsUnread).toEqual([]);
      // Nothing of a comment reaches the database or the store.
      const sent = JSON.stringify([query.mock.calls, store.mock.calls]);
      expect(sent).not.toContain("Pojasni");
      expect(sent).not.toContain(AUTHOR);
    }
  });

  it("carry no author, initials or date, and no other preview has them", async () => {
    store.mockResolvedValue(STORED);
    const logged = [
      vi.spyOn(console, "error").mockImplementation(() => {}),
      vi.spyOn(console, "log").mockImplementation(() => {}),
    ];
    const carrying = [...COMMENTING];
    for (const route of [...carrying, "preview", "preview-images"]) {
      const response = await send(route, COMMENTED);
      expect(response.status).toBe(200);
      const answer = await response.text();
      for (const personal of [AUTHOR, "IOX", "2026-03-04"]) expect(answer).not.toContain(personal);
      expect(answer.includes("Pojasni ovo.")).toBe(carrying.includes(route));
    }
    store.mockRejectedValue(new Error("izmišljena greška pohrane"));
    expect((await send("preview-lists", COMMENTED)).status).toBe(503);
    const lines = JSON.stringify(logged.map((spy) => spy.mock.calls));
    expect(lines).not.toContain(AUTHOR);
    expect(lines).not.toContain("Pojasni");
    logged.forEach((spy) => spy.mockRestore());
  });

  it("reach nobody the gate refuses, as a teacher or a mentor of the work", async () => {
    for (const route of [...COMMENTING]) {
      query.mockReset().mockResolvedValue({ rows: [{ outcome: "not_allowed" }], rowCount: 1 });
      const response = await send(route, COMMENTED);
      expect(response.status).toBe(403);
      expect(await response.text()).not.toContain("Pojasni");
    }
    // These answers for the student who owns the work are the only ones with the field.
    const carrying = ROUTES.filter((route) =>
      route.responses.some((answer) =>
        JSON.stringify(answer.body ?? {}).includes("commentsUnread"),
      ),
    );
    expect(carrying.map(({ id, access }) => [id, access])).toEqual([
      ["work.imports.post", "student_owner"],
      ["work.imports.preview-lists.post", "student_owner"],
      ["work.imports.review.post", "student_owner"],
      ["work.imports.review-full.post", "student_owner"],
      ["work.imports.preview-full.post", "student_owner"],
      ["work.imports.review-cited.post", "student_owner"],
      ["work.imports.preview-cited.post", "student_owner"],
      ["work.imports.review-file.post", "student_owner"],
      ["work.imports.preview-file.post", "student_owner"],
      ["work.imports.review-odt.post", "student_owner"],
      ["work.imports.file.post", "student_owner"],
    ]);
  });
});

it.each([
  "review-full",
  "preview-full",
  "review-cited",
  "preview-cited",
  "review-file",
  "preview-file",
])("keeps the form of the text on %s, in the published shape", async (route) => {
  const contract = ROUTES.find(({ id }) => id === `work.imports.${route}.post`)!;
  store.mockResolvedValue(STORED);
  const response = await send(route, docx(EVERY_LAYOUT, NOTES));
  const body = (await response.json()) as {
    content: unknown;
    formattingOmitted: { kind: string; count: number }[];
  };
  expect(response.status).toBe(200);
  const shape = contract.responses[0]!.body!;
  expect([...Value.Errors(shape, body)].map(({ path }) => path)).toEqual([]);
  const text = JSON.stringify(body.content);
  for (const form of [
    '"align":"justify"',
    '"indent":2',
    '"strike"',
    '"sup"',
    '"sub"',
    '"smallCaps"',
    '"color":"blue"',
    '"twips":20',
    '"highlight"',
  ])
    expect(text).toContain(form);
  // Still left out: double strikethrough (v5 has one line), a table cell (plain text) and
  // the alignment or indent of a heading and a quote. Single strikethrough is kept.
  expect(body.formattingOmitted).toEqual([
    { kind: "alignment", count: 2 },
    { kind: "caps", count: 1 },
    { kind: "color", count: 1 },
    { kind: "highlight", count: 1 },
    { kind: "indent", count: 1 },
    { kind: "strikethrough", count: 5 },
    { kind: "subscript", count: 1 },
    { kind: "superscript", count: 1 },
    { kind: "underline", count: 1 },
  ]);
});

describe("line breaks, tabs and horizontal rules (ED-POB-101-SRV, ED-POB-121-SRV)", () => {
  const LINES = docx(
    `<w:p><w:pPr><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="9072"/></w:tabs></w:pPr><w:r><w:t>Prvi</w:t><w:br/><w:t>drugi</w:t><w:tab/><w:t>3</w:t></w:r></w:p><w:p><w:pPr><w:pStyle w:val="HorizontalLine"/></w:pPr></w:p><w:p><w:r><w:t>Kraj</w:t></w:r></w:p>`,
  );
  type Answer = {
    content: { nodes: { type: string }[] };
    formattingOmitted: { kind: string; count: number }[];
  };
  const read = async (route: string) => {
    store.mockResolvedValue(STORED);
    const response = await send(route, LINES);
    expect(response.status).toBe(200);
    const body = (await response.json()) as Answer;
    const contract = ROUTES.find(({ id }) => id === `work.imports.${route}.post`)!;
    expect([...Value.Errors(contract.responses[0]!.body!, body)]).toEqual([]);
    return body;
  };
  const kinds = ({ formattingOmitted }: Answer) => formattingOmitted.map(({ kind }) => kind);

  it.each(["review-file", "preview-file"])("come as they are on %s", async (route) => {
    const body = await read(route);
    expect(body.content.nodes.slice(-3)).toMatchObject([
      {
        type: "paragraph",
        layout: { tabStops: [{ align: "right", leader: "dots", position: 9072 }] },
        children: [
          { type: "text", text: "Prvi" },
          { type: "hardBreak" },
          { type: "text", text: "drugi\t3" },
        ],
      },
      { type: "horizontalRule" },
      { type: "paragraph" },
    ]);
    expect(kinds(body)).not.toContain("lineBreak");
    expect(kinds(body)).not.toContain("tab");
  });

  it.each(["review-cited", "preview-cited"])(
    "are spaces and counted on %s, as before",
    async (route) => {
      const body = await read(route);
      const text = JSON.stringify(body.content);
      expect(text).toContain("Prvi drugi 3");
      expect(text).not.toMatch(/hardBreak|horizontalRule|tabStops/u);
      expect(kinds(body)).toEqual(expect.arrayContaining(["lineBreak", "tab"]));
    },
  );
});

describe("an ODT (ED-POB-114-SRV, 116, 117)", () => {
  const AUTHOR = "Izmišljena Osoba";
  const NAMES = ["office", "text", "style"].map(
    (name) => `xmlns:${name}="urn:oasis:names:tc:opendocument:xmlns:${name}:1.0"`,
  );
  const xml = (root: string, inner: string) =>
    `<?xml version="1.0" encoding="UTF-8"?><office:${root} ${NAMES.join(" ")} xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/">${inner}</office:${root}>`;
  const ODT = Buffer.from(
    zipSync({
      mimetype: [strToU8("application/vnd.oasis.opendocument.text"), { level: 0 }],
      "content.xml": strToU8(
        xml(
          "document-content",
          '<office:automatic-styles><style:style style:name="T1" style:family="text"><style:text-properties fo:color="#1849dc" fo:font-variant="small-caps" fo:letter-spacing="1pt"/></style:style></office:automatic-styles>' +
            `<office:body><office:text><text:p text:style-name="Moj_20_stil"><text:span text:style-name="T1">Rečenica</text:span><office:annotation><dc:creator>${AUTHOR}</dc:creator><text:p>Pojasni ovo.</text:p></office:annotation></text:p></office:text></office:body>`,
        ),
      ),
      "styles.xml": strToU8(
        xml(
          "document-styles",
          '<office:styles><style:style style:name="Moj_20_stil" style:display-name="Moj stil" style:family="paragraph"><style:paragraph-properties fo:text-align="center"/></style:style></office:styles>',
        ),
      ),
      "META-INF/manifest.xml": strToU8(
        '<?xml version="1.0" encoding="UTF-8"?><manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>',
      ),
    }),
  ).toString("base64");

  it("keeps its form and styles on review-odt, its comments only counted", async () => {
    const route = "review-odt";
    store.mockResolvedValue(STORED);
    const response = await send(route, ODT);
    expect(response.status).toBe(200);
    const answer = await response.text();
    const body = JSON.parse(answer) as Record<string, unknown>;
    const contract = ROUTES.find(({ id }) => id === `work.imports.${route}.post`)!;
    expect([...Value.Errors(contract.responses[0]!.body!, body)]).toEqual([]);
    expect(body).toMatchObject({
      fileFormat: "odt",
      content: {
        schemaVersion: 5,
        paragraphStyles: [{ name: "Moj stil" }],
        nodes: [{ type: "paragraph", children: [{ text: "Rečenica" }] }],
      },
      traces: [{ traceKind: "comment", count: 1 }],
      omitted: [{ omittedKind: "comment", count: 1 }],
      comments: [],
    });
    for (const mark of ['"smallCaps"', '"color":"blue"', '"twips":20'])
      expect(answer).toContain(mark);
    for (const personal of [AUTHOR, "Pojasni"]) expect(answer).not.toContain(personal);
    expect(store).not.toHaveBeenCalled();
  });

  it("is a reader refusal on every other route, as a DOCX is on its own", async () => {
    for (const route of ["preview", "preview-lists", "review-full", "review-cited", "review-file"])
      expect((await send(route, ODT)).status).toBe(422);
    expect((await send("preview-file", ODT)).status).toBe(422);
    expect((await send("review-odt", docx(""))).status).toBe(422);
  });
});

describe("the file prepared for confirmation (ED-POB-62-SRV)", () => {
  const KEY = "0f0f0f0f-0000-4000-8000-0000000000ab";
  const contract = ROUTES.find(({ id }) => id === "work.imports.file.post")!;
  const prepare = (requestKey?: string, fileBase64 = docx()) =>
    send("file", fileBase64, { body: JSON.stringify({ fileBase64, fileName: null, requestKey }) });
  const stored = () =>
    query.mock.calls.filter(([sql]) => sql.includes("prepare_import")).map(([, values]) => values!);

  beforeEach(() => {
    store.mockResolvedValue(STORED);
    query.mockImplementation((sql) =>
      Promise.resolve({
        rows: [
          sql.includes("prepare_import")
            ? {
                outcome: "prepared",
                baseRevision: 4,
                preparedAt: new Date("2026-12-02T10:00:00.000Z"),
              }
            : { outcome: "allowed" },
        ] as never[],
        rowCount: 1,
      }),
    );
  });

  it("stores the manifest of the content it answers, pictures included", async () => {
    const response = await prepare();
    expect(response.status).toBe(201);
    const body = (await response.json()) as Preview & { importId: string; manifestSha256: string };
    expect([...Value.Errors(contract.responses[0]!.body!, body)]).toEqual([]);
    expect(body).toMatchObject({ baseRevision: 4, expiresAt: "2026-12-02T11:00:00.000Z" });
    expect(body.content.nodes.at(-1)).toMatchObject({ type: "image", ...STORED });
    expect(stored()).toHaveLength(1);
    const [documentId, importId, manifest, sha256] = stored()[0]!;
    expect([documentId, importId, sha256]).toEqual([
      "izmisljeni-rad",
      body.importId,
      body.manifestSha256,
    ]);
    expect(JSON.parse(manifest as string)).toMatchObject({
      manifestSchema: "ductus-import-manifest-v2",
      contentSchemaVersion: 5,
    });
  });

  it("keeps every mark, a list of three levels and the captions (ED-POB-35-SRV)", async () => {
    const TARGETS = [
      "https://primjer.example.invalid/",
      "mailto:netko@example.invalid",
      "javascript:alert(1)",
      "file:///C:/tajno.docx",
    ];
    const marked = [
      ["Podcrtano", '<w:u w:val="single"/>', "underline"],
      ["Precrtano", "<w:strike/>", "strike"],
      ["Eksponent", '<w:vertAlign w:val="superscript"/>', "sup"],
      ["Indeks", '<w:vertAlign w:val="subscript"/>', "sub"],
    ] as const;
    const numbering = `${HEAD}<w:numbering ${W}><w:abstractNum w:abstractNumId="0">${lvl(0, "upperRoman", "%1.", 1)}${lvl(1, "decimal", "%2)", 1)}${lvl(2, "bullet", "–", 1)}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;
    const link = (id: string, word: string, more = "") =>
      `<w:hyperlink r:id="${id}"${more}>${text(word)}</w:hyperlink>`;
    const caption = (title: string) => formed('<w:pStyle w:val="Caption"/>', text(title));
    const file = docx(
      caption("Slika 1. Hrpa lišća") +
        `<w:p>${marked.map(([word, form]) => text(word, form)).join("")}</w:p>` +
        `<w:p>${link("rId9", "Poveznica")}${link("rId9", "Odjeljak", ' w:anchor="dio"')}${link("rId10", "Pošta")}</w:p>` +
        `<w:p>${link("rId11", "Skripta")}${link("rId12", "Datoteka")}<w:hyperlink w:anchor="x">${text("Sidro")}</w:hyperlink></w:p>` +
        formed('<w:pStyle w:val="Heading1"/>', link("rId9", "Naslovna")) +
        ["Prva", "Druga", "Treća"].map((word, level) => item(level, text(word))).join("") +
        caption("Tablica 1. Stabla") +
        `<w:tbl><w:tr><w:tc><w:p>${text("Hrast")}</w:p></w:tc></w:tr></w:tbl>` +
        formed('<w:jc w:val="distribute"/>', text("Nepoznato", "<w:dstrike/>")),
      {
        "word/numbering.xml": strToU8(numbering),
        "word/_rels/document.xml.rels": strToU8(
          `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId7" Type="${REL}/image" Target="media/a.png"/><Relationship Id="rId8" Type="${REL}/numbering" Target="numbering.xml"/>${TARGETS.map((target, i) => `<Relationship Id="rId${9 + i}" Type="${REL}/hyperlink" Target="${target}" TargetMode="External"/>`).join("")}</Relationships>`,
        ),
      },
    );
    const response = await prepare(undefined, file);
    expect(response.status).toBe(201);
    const body = (await response.json()) as Preview & {
      formattingOmitted: { kind: string; count: number }[];
    };
    expect([...Value.Errors(contract.responses[0]!.body!, body)]).toEqual([]);
    const { nodes } = body.content;
    expect(nodes.find(({ type }) => type === "image")).toMatchObject({ title: "Hrpa lišća" });
    expect(nodes.find(({ type }) => type === "table")).toMatchObject({ title: "Stabla" });
    expect(JSON.stringify(nodes)).not.toMatch(/Slika 1|Tablica 1/u);
    const child = (word: string) =>
      nodes
        .flatMap(({ children }) => (children ?? []) as { text?: string; marks?: unknown[] }[])
        .find((inline) => inline.text === word);
    for (const [word, , mark] of marked) expect(child(word)?.marks).toEqual([mark, "imported"]);
    for (const [word, href] of [
      ["Poveznica", TARGETS[0]],
      ["Odjeljak", `${TARGETS[0]}#dio`],
      ["Pošta", TARGETS[1]],
      ["Naslovna", TARGETS[0]],
    ] as const)
      expect(child(word)?.marks).toContainEqual({ type: "link", href });
    // A script, a local file and a place in the file stay text; the address is nowhere in the answer.
    expect(child("SkriptaDatotekaSidro")?.marks).toEqual(["imported"]);
    expect(JSON.stringify(body)).not.toMatch(/javascript:|file:/u);
    expect(
      nodes.slice(-5, -2).map(({ type, level, listStyle }) => [type, level, listStyle]),
    ).toEqual([
      ["orderedItem", undefined, "upperRomanDot"],
      ["orderedItem", 1, "decimalParen"],
      ["bulletItem", 2, "dash"],
    ]);
    // What the document cannot hold is left out and told.
    expect(child("Nepoznato")?.marks).toEqual(["imported"]);
    expect(body.formattingOmitted).toEqual(
      expect.arrayContaining([
        { kind: "alignment", count: 1 },
        { kind: "link", count: 3 },
        { kind: "strikethrough", count: 1 },
      ]),
    );
  });

  it("reads a link inside a link, and gives no title beside a picture left out (ED-POB-35-SRV)", async () => {
    const to = (id: string, inner: string) => `<w:hyperlink r:id="${id}">${inner}</w:hyperlink>`;
    const caption = (title: string) => formed('<w:pStyle w:val="Caption"/>', text(title));
    const chart =
      '<w:p><w:r><w:drawing><wp:inline><wp:extent cx="1" cy="1"/><wp:docPr id="2" name="c"/><a:graphic><a:graphicData/></a:graphic></wp:inline></w:drawing></w:r></w:p>';
    const file = docx(
      caption("Slika 1. Prva") +
        chart +
        `<w:p>${to("rId9", to("rId10", text("Unutra")) + text("Vani"))}</w:p>`,
      {
        "word/_rels/document.xml.rels": strToU8(
          `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId7" Type="${REL}/image" Target="media/a.png"/><Relationship Id="rId8" Type="${REL}/numbering" Target="numbering.xml"/><Relationship Id="rId9" Type="${REL}/hyperlink" Target="https://vani.example.invalid/" TargetMode="External"/><Relationship Id="rId10" Type="${REL}/hyperlink" Target="https://unutra.example.invalid/" TargetMode="External"/></Relationships>`,
        ),
      },
    );
    const response = await prepare(undefined, file);
    expect(response.status).toBe(201);
    const { content, omitted } = (await response.json()) as Preview & {
      omitted: { omittedKind: string; count: number }[];
    };
    expect(omitted).toContainEqual({ omittedKind: "image", count: 1 });
    expect(content.nodes.filter((node) => "title" in node)).toEqual([]);
    expect(JSON.stringify(content.nodes)).toContain("Slika 1. Prva");
    const link = (href: string) => [{ type: "link", href }, "imported"];
    expect(content.nodes.at(-1)?.children).toEqual([
      { type: "text", text: "Unutra", marks: link("https://unutra.example.invalid/") },
      { type: "text", text: "Vani", marks: link("https://vani.example.invalid/") },
    ]);
  });

  it("gives the same import and content for a repeat with the same key", async () => {
    const first = await (await prepare(KEY)).json();
    expect(await (await prepare(KEY.toUpperCase())).json()).toEqual(first);
    expect(stored()[1]).toEqual(stored()[0]);
    expect(((await (await prepare()).json()) as { importId: string }).importId).not.toBe(
      (first as { importId: string }).importId,
    );
  });

  it("refuses a work that no longer takes an import, and another's work", async () => {
    const answer = (prepared: () => object) =>
      query.mockImplementation(async (sql) => ({
        rows: [sql.includes("prepare_import") ? prepared() : { outcome: "allowed" }] as never[],
        rowCount: 1,
      }));
    answer(() => ({ outcome: "not_allowed" }));
    expect((await prepare()).status).toBe(403);
    answer(() => {
      throw Object.assign(new Error("not authorized"), { code: "ZD403" });
    });
    expect((await prepare()).status).toBe(404);
  });
});

describe("the citations of Zotero and Mendeley (ED-POB-34-SRV)", () => {
  const SHOWN = "(Šumić, 2019)";
  const record = {
    type: "book",
    title: "Izmišljena knjiga o šumama",
    author: [{ family: "Šumić", given: "Iva" }],
    issued: { "date-parts": [["2019"]] },
    ...Object.fromEntries([["URL", "https://ne-otvaraj.example.invalid/"]]),
  };
  const run = (content: string) => `<w:r>${content}</w:r>`;
  const field = (json: string) =>
    `<w:p>${run('<w:fldChar w:fldCharType="begin"/>')}${run(`<w:instrText>ADDIN ZOTERO_ITEM CSL_CITATION ${json.replaceAll("<", "&lt;")}</w:instrText>`)}${run('<w:fldChar w:fldCharType="separate"/>')}${run(`<w:t>${SHOWN}</w:t>`)}${run('<w:fldChar w:fldCharType="end"/>')}</w:p>`;
  const CITED = docx(
    field(
      JSON.stringify({
        properties: { plainCitation: SHOWN },
        citationItems: [
          { id: 1, uris: ["https://ne-otvaraj.example.invalid/1"], itemData: record },
        ],
      }),
    ) + field('{"citationItems":[{'),
  );
  type Cited = {
    content: {
      nodes: { children?: { type: string; sourceId?: string }[] }[];
      sources: { id: string; title: string }[];
    };
    omitted: { omittedKind: string; count: number }[];
  };
  const citations = (body: Cited) =>
    body.content.nodes
      .flatMap(({ children }) => children ?? [])
      .filter(({ type }) => type === "citation");

  it.each(["review-cited", "preview-cited", "review-file", "preview-file"])(
    "come on %s with their sources, under the same ids each time, and no address is opened",
    async (route) => {
      store.mockResolvedValue(STORED);
      const contract = ROUTES.find(({ id }) => id === `work.imports.${route}.post`)!;
      const save = ROUTES.find(({ id }) => id === "student.work-source-records.put")!;
      const open = globalThis.fetch;
      const fetched = vi.spyOn(globalThis, "fetch").mockImplementation((url, init) => {
        // The requests of this test go to the local server; any other one is a failure.
        if (!String(url).startsWith(`http://127.0.0.1:${server.port}/`)) throw new Error("opened");
        return open(url, init);
      });
      try {
        const answers: Cited[] = [];
        while (answers.length < 2) {
          const response = await send(route, CITED);
          expect(response.status).toBe(200);
          answers.push((await response.json()) as Cited);
        }
        expect(fetched).toHaveBeenCalledTimes(2);
        const [first, again] = answers as [Cited, Cited];
        expect([...Value.Errors(contract.responses[0]!.body!, first)]).toEqual([]);
        expect(first.content.sources).toMatchObject([{ title: record.title }]);
        const [source] = first.content.sources;
        expect(citations(first)).toEqual([{ type: "citation", sourceId: source!.id }]);
        expect(again.content.sources).toEqual(first.content.sources);
        // The record goes on as it is to the route that saves a source under its own id.
        expect(Value.Check(save.request.body!, { record: source })).toBe(true);
        // The broken field stays text and is in the report of the import.
        expect(JSON.stringify(first.content.nodes)).toContain(SHOWN);
        expect(first.omitted).toContainEqual({ omittedKind: "field", count: 1 });
      } finally {
        fetched.mockRestore();
      }
    },
  );

  it("stay text in the file prepared for confirmation when the student wants so", async () => {
    store.mockResolvedValue(STORED);
    const answer = (wanted?: boolean) => {
      query.mockImplementation((sql) =>
        Promise.resolve({
          rows: [
            sql.includes("prepare_import")
              ? { outcome: "prepared", baseRevision: 1, preparedAt: new Date() }
              : { outcome: "allowed" },
          ] as never[],
          rowCount: 1,
        }),
      );
      const body = { fileBase64: CITED, fileName: null, citations: wanted };
      return send("file", CITED, { body: JSON.stringify(body) });
    };
    const kept = (await (await answer()).json()) as Cited;
    expect([citations(kept).length, kept.content.sources.length]).toEqual([1, 1]);
    const plain = (await (await answer(false)).json()) as Cited;
    expect([citations(plain).length, plain.content.sources.length]).toEqual([0, 0]);
    expect(JSON.stringify(plain.content.nodes).split(SHOWN)).toHaveLength(3);
  });

  it("stay text on the routes published before, whose answer has no sources", async () => {
    store.mockResolvedValue(STORED);
    for (const route of ["review", "preview-lists", "review-full", "preview-full"]) {
      const body = (await (await send(route, CITED)).json()) as Cited;
      expect(citations(body)).toEqual([]);
      expect(body.content.sources).toEqual([]);
      expect(body.omitted).toContainEqual({ omittedKind: "field", count: 2 });
    }
  });
});
