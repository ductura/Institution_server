// ED-POB-58-SRV: Word's own comments: the edges in the text, word/comments.xml
// with the comments, and word/commentsExtended.xml with what answers what and
// what is resolved.
import { zagrebWall } from "../../domain/index.ts";
import type { PlacedComments, PrintedComment } from "./comments.ts";
import type { ExportRun } from "./model.ts";
import { xmlEscape } from "./xml.ts";

const starts = (ids: readonly number[]): string =>
  ids.map((id) => `<w:commentRangeStart w:id="${id}"/>`).join("");
const ends = (ids: readonly number[]): string =>
  ids
    .map((id) => `<w:commentRangeEnd w:id="${id}"/><w:r><w:commentReference w:id="${id}"/></w:r>`)
    .join("");

export const commentEdge = ({ at, ids }: NonNullable<ExportRun["comments"]>): string =>
  at === "start" ? starts(ids) : ends(ids);

const OPENING = /<w:p>(?:<w:pPr>.*?<\/w:pPr>)?/su;

/** The edges around the text of the paragraphs from `from` to the end of the one that ends at `to`. */
function around(xml: string, from: number, to: number, ids: readonly number[]): string {
  const opening = OPENING.exec(xml.slice(from));
  if (opening === null || to < 0) return xml;
  const start = from + opening.index + opening[0].length;
  return xml.slice(0, start) + starts(ids) + xml.slice(start, to) + ends(ids) + xml.slice(to);
}

/** Of a table only its caption: a comment cannot begin in one cell and end below the table. */
export function commentedBlock(
  xml: string,
  kind: string,
  ids: readonly number[] | undefined,
): string {
  if (ids === undefined) return xml;
  if (kind !== "table") return around(xml, 0, xml.lastIndexOf("</w:p>"), ids);
  const from = xml.indexOf('<w:p><w:pPr><w:pStyle w:val="Caption"/>');
  return around(xml, Math.max(from, 0), xml.indexOf("</w:p>", Math.max(from, 0)), ids);
}

/** On the title of the work, or on the first paragraph of a file without one. */
export function commentedWork(body: string, ids: readonly number[]): string {
  if (ids.length === 0) return body;
  const title = body.indexOf('<w:pStyle w:val="Title"/>');
  const from = title < 0 ? 0 : body.lastIndexOf("<w:p>", title);
  return around(body, from, body.indexOf("</w:p>", from), ids);
}

/** The id of a paragraph in the file: eight digits under 0x80000000, one for each comment. */
const paraId = (id: number): string => (id + 1).toString(16).toUpperCase().padStart(8, "0");

const two = (part: number): string => String(part).padStart(2, "0");
/** Word shows w:date as it stands, without a time zone, so it is the time in Croatia. */
function wordDate(at: string): string {
  const { year, month, day, hour, minute } = zagrebWall(Date.parse(at));
  return `${year}-${two(month)}-${two(day)}T${two(hour)}:${two(minute)}:00Z`;
}

function commentXml(comment: PrintedComment, id: number): string {
  const last = comment.lines.length - 1;
  const paragraphs = comment.lines
    .map(
      (line, index) =>
        `<w:p${index === last ? ` w14:paraId="${paraId(id)}"` : ""}>${index === 0 ? "<w:r><w:annotationRef/></w:r>" : ""}<w:r><w:t xml:space="preserve">${xmlEscape(line)}</w:t></w:r></w:p>`,
    )
    .join("");
  const author = xmlEscape(comment.author);
  return `<w:comment w:id="${id}" w:author="${author}" w:date="${wordDate(comment.at)}" w:initials="${author.slice(0, 1)}">${paragraphs}</w:comment>`;
}

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const MC = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const W14 = "http://schemas.microsoft.com/office/word/2010/wordml";
const W15 = "http://schemas.microsoft.com/office/word/2012/wordml";
const TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/** The parts of the comments, their types and their relationships; all empty without a comment. */
export function commentParts(
  head: string,
  { list }: PlacedComments = { list: [], onWork: [] },
): { readonly parts: [string, string][]; readonly types: string; readonly rels: string } {
  if (list.length === 0) return { parts: [], types: "", rels: "" };
  const extended = list
    .map(
      ({ parent, done }, id) =>
        `<w15:commentEx w15:paraId="${paraId(id)}"${parent === undefined ? "" : ` w15:paraIdParent="${paraId(parent)}"`} w15:done="${done ? 1 : 0}"/>`,
    )
    .join("");
  return {
    parts: [
      [
        "word/comments.xml",
        `${head}<w:comments xmlns:w="${W}" xmlns:mc="${MC}" xmlns:w14="${W14}" mc:Ignorable="w14">${list.map(commentXml).join("")}</w:comments>`,
      ],
      [
        "word/commentsExtended.xml",
        `${head}<w15:commentsEx xmlns:mc="${MC}" xmlns:w15="${W15}" mc:Ignorable="w15">${extended}</w15:commentsEx>`,
      ],
    ],
    types: `<Override PartName="/word/comments.xml" ContentType="${TYPE}.comments+xml"/><Override PartName="/word/commentsExtended.xml" ContentType="${TYPE}.commentsExtended+xml"/>`,
    rels: `<Relationship Id="rIdC" Type="${REL}/comments" Target="comments.xml"/><Relationship Id="rIdCE" Type="http://schemas.microsoft.com/office/2011/relationships/commentsExtended" Target="commentsExtended.xml"/>`,
  };
}
