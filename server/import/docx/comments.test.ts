// ED-POB-36-SRV: the comments of a DOCX become points with their text and place. The author, the
// initials and the date never leave the file, and the content, the counts and the hashes stay as
// they were. Every package is built here from invented text.
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import {
  IMPORT_READ_LIMITS,
  MAX_IMPORT_COMMENT_QUOTE,
  MAX_IMPORT_COMMENT_TEXT,
  MAX_IMPORT_COMMENTS,
} from "../../contracts/index.ts";

import { prepareDocxImportV4, readDocx, readDocxV4 } from "./index.ts";

const HEAD = '<?xml version="1.0" encoding="UTF-8"?>';
const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const EXTENDED = "http://schemas.microsoft.com/office/2011/relationships/commentsExtended";
const AUTHOR = "Izmišljena Osoba";

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const para = (inner: string) => `<w:p>${inner}</w:p>`;
const start = (id: number) => `<w:commentRangeStart w:id="${id}"/>`;
const end = (id: number) =>
  `<w:commentRangeEnd w:id="${id}"/><w:r><w:commentReference w:id="${id}"/></w:r>`;
const about = (id: number, inner: string) => `${start(id)}${inner}${end(id)}`;
const comment = (id: number, ...paragraphs: string[]) =>
  `<w:comment w:id="${id}" w:author="${AUTHOR}" w:initials="IOX" w:date="2026-03-04T05:06:07Z">${paragraphs
    .map((text, i) => {
      const paraId = i === paragraphs.length - 1 ? ` w14:paraId="${paraIdOf(id)}"` : "";
      return `<w:p${paraId}><w:r><w:annotationRef/></w:r>${run(text)}</w:p>`;
    })
    .join("")}</w:comment>`;
const paraIdOf = (id: number) => (id + 0xa00).toString(16).toUpperCase().padStart(8, "0");
const extended = (id: number, more: string) =>
  `<w15:commentEx w15:paraId="${paraIdOf(id)}" ${more}/>`;

function pack(body: string, comments?: string, threads?: string): Uint8Array {
  const types = `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`;
  const rels = (inner: string) =>
    strToU8(
      `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${inner}</Relationships>`,
    );
  const rel = (id: string, type: string, target: string) =>
    `<Relationship Id="${id}" Type="${type}" Target="${target}"/>`;
  return zipSync({
    "[Content_Types].xml": strToU8(HEAD + types),
    "_rels/.rels": rels(rel("rId1", `${REL}/officeDocument`, "word/document.xml")),
    "word/_rels/document.xml.rels": rels(
      (comments === undefined ? "" : rel("rId1", `${REL}/comments`, "comments.xml")) +
        (threads === undefined ? "" : rel("rId2", EXTENDED, "commentsExtended.xml")),
    ),
    "word/document.xml": strToU8(`${HEAD}<w:document ${NS}><w:body>${body}</w:body></w:document>`),
    ...(comments === undefined
      ? {}
      : {
          "word/comments.xml": strToU8(`${HEAD}<w:comments ${NS}>${comments}</w:comments>`),
        }),
    ...(threads === undefined ? {} : { "word/commentsExtended.xml": strToU8(threads) }),
  });
}
const threadsXml = (inner: string) => `${HEAD}<w15:commentsEx ${NS}>${inner}</w15:commentsEx>`;

function read(bytes: Uint8Array) {
  const result = readDocxV4(bytes, IMPORT_READ_LIMITS, undefined, undefined, false, true);
  if (!result.ok) throw new Error(`refused: ${result.code}`);
  return result;
}

describe("the comments of a DOCX", () => {
  it("gives the text, the commented words and the block of each, in the order of the text", () => {
    const { content, comments } = read(
      pack(
        para(run("Uvod")) +
          para(run("Prva ") + about(7, run("rečenica") + run(" teksta"))) +
          para(run("Kraj") + `<w:r><w:commentReference w:id="3"/></w:r>`),
        comment(3, "Nedostaje zaključak.") + comment(7, "Pojasni.", "Navedi izvor."),
      ),
    );
    expect(comments).toEqual({
      comments: [
        {
          nodeId: content.nodes[1]!.id,
          quote: "rečenica teksta",
          text: "Pojasni.\nNavedi izvor.",
          shortened: false,
        },
        {
          nodeId: content.nodes[2]!.id,
          quote: null,
          text: "Nedostaje zaključak.",
          shortened: false,
        },
      ],
      unread: [],
    });
  });

  it("places a range over several paragraphs, between blocks and in a table", () => {
    const cell = (inner: string) => `<w:tc>${inner}</w:tc>`;
    const table = (inner: string) => `<w:tbl><w:tr>${inner}</w:tr></w:tbl>`;
    const { content, comments } = read(
      pack(
        para(run("Uvod")) +
          start(1) +
          para(run("Jedan")) +
          para(run("Dva") + end(1)) +
          table(cell(para(run("A"))) + cell(para(about(2, run("B"))))) +
          // A paragraph between the cells: the table is read again as paragraphs.
          table(cell(para(about(4, run("C")))) + cell(para(run("x".repeat(20_000))))),
        comment(1, "Spoji.") + comment(2, "Provjeri broj.") + comment(4, "Skrati."),
      ),
    );
    const nodeOf = (text: string) =>
      content.nodes.find((node) => JSON.stringify(node).includes(`"${text}"`))!.id;
    expect(content.nodes.map((node) => node.type)).toEqual([
      "paragraph",
      "paragraph",
      "paragraph",
      "table",
      "paragraph",
      "paragraph",
    ]);
    expect(comments.comments).toMatchObject([
      { nodeId: nodeOf("Jedan"), quote: "Jedan Dva" },
      { nodeId: nodeOf("A"), quote: "B" },
      { nodeId: nodeOf("C"), quote: "C" },
    ]);
  });

  it("lists a comment that stands in no block last, without a place", () => {
    const { comments } = read(
      pack(para(about(2, run("Tekst"))), comment(1, "U zaglavlju.") + comment(2, "U tekstu.")),
    );
    expect(comments.comments).toMatchObject([
      { text: "U tekstu." },
      { nodeId: null, quote: null, text: "U zaglavlju." },
    ]);
  });

  it("only counts replies, resolved and empty comments", () => {
    const body = para([1, 2, 3, 4].map((id) => about(id, run(`dio${id}`))).join(""));
    const part =
      comment(1, "Otvoren.") + comment(2, "Odgovor.") + comment(3, "Riješen.") + comment(4, " ");
    const threads = threadsXml(
      extended(1, 'w15:done="0"') +
        extended(2, `w15:paraIdParent="${paraIdOf(1)}" w15:done="0"`) +
        extended(3, 'w15:done="1"'),
    );
    const { comments } = read(pack(body, part, threads));
    expect(comments.comments.map((point) => point.text)).toEqual(["Otvoren."]);
    expect(comments.unread).toEqual([
      { reason: "empty", count: 1 },
      { reason: "reply", count: 1 },
      { reason: "resolved", count: 1 },
    ]);
    // A part that cannot be read takes nothing away: the file is read, the comments stay open.
    expect(read(pack(body, part, "<krivo")).comments.comments).toHaveLength(3);
  });

  it("bounds the number of comments and the length of every text", () => {
    const ids = Array.from({ length: MAX_IMPORT_COMMENTS + 5 }, (_, i) => i);
    const { comments } = read(
      pack(
        para(ids.map((id) => about(id, run("riječ "))).join("")),
        ids.map((id) => comment(id, `Točka ${id}`)).join(""),
      ),
    );
    expect(comments.comments).toHaveLength(MAX_IMPORT_COMMENTS);
    expect(comments.comments.at(-1)!.text).toBe(`Točka ${MAX_IMPORT_COMMENTS - 1}`);
    expect(comments.unread).toEqual([{ reason: "limit", count: 5 }]);

    // A letter of two code units on the bound is left out whole, never cut in half.
    const long = "a" + "😀".repeat(MAX_IMPORT_COMMENT_TEXT);
    const [point] = read(pack(para(about(1, run(long))), comment(1, long))).comments.comments;
    expect(point!.shortened).toBe(true);
    expect(point!.text).toHaveLength(MAX_IMPORT_COMMENT_TEXT - 1);
    expect(point!.quote).toHaveLength(MAX_IMPORT_COMMENT_QUOTE - 1);
    expect(point!.text.endsWith("😀") && point!.quote!.endsWith("😀")).toBe(true);
  });

  it("keeps markup as plain text and leaves deleted words and field codes out", () => {
    const { comments } = read(
      pack(
        para(
          about(
            1,
            run("prije") +
              `<w:del w:id="9"><w:r><w:delText>obrisano</w:delText></w:r></w:del>` +
              `<w:r><w:fldChar w:fldCharType="begin"/></w:r>${run("KOD")}<w:r><w:fldChar w:fldCharType="separate"/></w:r>${run(" poslije")}<w:r><w:fldChar w:fldCharType="end"/></w:r>`,
          ),
        ),
        comment(1, "&lt;b onclick=1&gt;Važno&lt;/b&gt;"),
      ),
    );
    expect(comments.comments).toMatchObject([
      { quote: "prije poslije", text: "<b onclick=1>Važno</b>" },
    ]);
  });

  it("reads no author, initials or date, and changes neither the content nor the manifest", () => {
    const body = para(run("Prva ") + about(1, run("rečenica")));
    const prepare = (part: string) => {
      let next = 0;
      const prepared = prepareDocxImportV4({
        bytes: pack(body, part),
        documentId: "izmisljeni-rad",
        fileName: null,
        limits: IMPORT_READ_LIMITS,
        importId: "11111111-1111-4111-8111-111111111111",
        uuid: () => `00000000-0000-4000-8000-${String((next += 1)).padStart(12, "0")}`,
        withLists: true,
      });
      if (!prepared.ok) throw new Error(prepared.code);
      return prepared.preview;
    };
    const first = prepare(comment(1, "Pojasni."));
    const everything = JSON.stringify({ ...first, images: [] });
    for (const personal of [AUTHOR, "IOX", "2026-03-04"])
      expect(everything).not.toContain(personal);
    expect(first.manifestText).not.toContain("Pojasni.");
    expect(first.contentCanonical).not.toContain("Pojasni.");
    expect(first.traces).toEqual([{ traceKind: "comment", count: 1 }]);
    expect(first.omitted).toEqual([{ omittedKind: "comment", count: 1 }]);
    // Other words of the comment change the file alone, not the hash of the content.
    const second = prepare(comment(1, "Drukčije."));
    expect(second.manifest.contentSha256).toBe(first.manifest.contentSha256);
  });

  it("moves a comment of an empty paragraph to the next block, in the import of v2 too", () => {
    const bytes = pack(
      para(run("Uvod")) + para(about(1, "")) + para(run("Dalje")),
      comment(1, "Proširi.") + comment(2, "a" + "\u0301".repeat(1001)),
    );
    const readV2 = (withComments: boolean) => {
      let next = 0;
      const uuid = () => `00000000-0000-4000-8000-${String((next += 1)).padStart(12, "0")}`;
      const result = readDocx(bytes, IMPORT_READ_LIMITS, uuid, withComments);
      if (!result.ok) throw new Error(result.code);
      return result;
    };
    const { content, comments } = readV2(true);
    // Without the comments the content and the ids of its blocks are the same.
    expect(readV2(false).content).toEqual(content);
    expect(readV2(false).comments).toEqual({ comments: [], unread: [] });
    const next = content.nodes.find((node) => JSON.stringify(node).includes("Dalje"))!;
    expect(comments).toEqual({
      comments: [{ nodeId: next.id, quote: null, text: "Proširi.", shortened: false }],
      // Text the document itself would refuse (bounded.ts) is only counted.
      unread: [{ reason: "limit", count: 1 }],
    });
  });

  it("is read only with the lists", () => {
    const bytes = pack(para(about(1, run("Tekst"))), comment(1, "Pojasni."));
    expect(readDocxV4(bytes, IMPORT_READ_LIMITS)).toMatchObject({
      ok: true,
      comments: { comments: [], unread: [] },
    });
  });
});
