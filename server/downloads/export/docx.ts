// DOCX writer for an export model: cover page, then the blocks of the work.
import type { PageSetup } from "../../domain/index.ts";
import { defaults, footerXml, pagedBody } from "./docx-pages.ts";
import type { ExportBlock, ExportModel, ExportRun } from "./model.ts";
import { writeZip, type ZipEntry } from "./zip.ts";
import { imageXml, tableXml, type ImagePart } from "./docx-table.ts";
import type { ExportImages } from "./image.ts";
import { xmlEscape } from "./xml.ts";
import { MATH_NS, texToOmml } from "./omml.ts";

export { xmlEscape };

/** Facts of the cover page; derived by the caller from the work, task and rules profile (§7). */
export type ExportCover = {
  readonly institution: string;
  readonly unit: string;
  readonly workType: string;
  readonly student: string;
  readonly mentor: string;
  readonly study?: string;
  readonly place?: string;
  readonly date?: string;
};

/** From the faculty rules profile; the document never carries page shape (§7). */
export type { PageSetup };
export const A4_PAGE: PageSetup = { widthTwips: 11906, heightTwips: 16838, marginTwips: 1418 };

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

type Links = string[];
/** The notes of `word/footnotes.xml` and the targets of their links (own part, own relationships). */
type Notes = { xml: string[]; links: Links };

/** A line feed is a break and a tab a tab stop; a literal one in `w:t` is not rendered (§4.2 allows both). */
function textParts(text: string): string {
  return text
    .split(/(\n|\t)/)
    .map((part) =>
      part === "\n"
        ? "<w:br/>"
        : part === "\t"
          ? "<w:tab/>"
          : part === ""
            ? ""
            : `<w:t xml:space="preserve">${xmlEscape(part)}</w:t>`,
    )
    .join("");
}

function run(r: ExportRun): string {
  const props =
    (r.bold ? "<w:b/>" : "") +
    (r.italic ? "<w:i/>" : "") +
    (r.superscript ? '<w:vertAlign w:val="superscript"/>' : "") +
    (r.subscript ? '<w:vertAlign w:val="subscript"/>' : "") +
    (r.highlight ? `<w:shd w:val="clear" w:color="auto" w:fill="${r.highlight.slice(1)}"/>` : "") +
    (r.language ? `<w:lang w:val="${xmlEscape(r.language)}"/>` : "") +
    (r.underline || r.href !== undefined ? '<w:u w:val="single"/>' : "");
  return `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ""}${textParts(r.text)}</w:r>`;
}

function runs(items: readonly ExportRun[], links: Links, notes?: Notes, prefix = "rIdL"): string {
  return items
    .map((r) => {
      if (r.footnote !== undefined && notes !== undefined) return noteReference(r.footnote, notes);
      // An inline formula is a Word equation; one that cannot be converted stays its LaTeX text.
      if (r.formula !== undefined) return texToOmml(r.formula, false) ?? run(r);
      if (r.href === undefined) return run(r);
      links.push(r.href);
      return `<w:hyperlink r:id="${prefix}${links.length}">${run(r)}</w:hyperlink>`;
    })
    .join("");
}

/**
 * A footnote (document v4 §3.3) as a Word footnote: the reference in the text
 * and the note, with its bold, italic and links, in `word/footnotes.xml`. Ids
 * -1 and 0 are the separators, so the note numbered n has id n.
 */
function noteReference(note: NonNullable<ExportRun["footnote"]>, notes: Notes): string {
  const sup = '<w:rPr><w:vertAlign w:val="superscript"/></w:rPr>';
  notes.xml.push(
    `<w:footnote w:id="${note.number}"><w:p><w:pPr><w:pStyle w:val="FootnoteText"/></w:pPr><w:r>${sup}<w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> </w:t></w:r>${runs(note.runs, notes.links, undefined, "rIdF")}</w:p></w:footnote>`,
  );
  return `<w:r>${sup}<w:footnoteReference w:id="${note.number}"/></w:r>`;
}

const plain = (text: string, style?: string, jc?: string): string =>
  `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}${jc ? `<w:jc w:val="${jc}"/>` : ""}</w:pPr>${run({ text, bold: false, italic: false, superscript: false, subscript: false })}</w:p>`;

function block(
  b: ExportBlock,
  links: Links,
  notes: Notes,
  width: number,
  formatted = false,
): string {
  switch (b.kind) {
    case "heading": {
      const numbered =
        formatted &&
        /^(?:\d+(?:\.\d+)*|[ivxlcdm]+)[.)]?\s+/iu.test(
          b.runs
            .map((r) => r.text)
            .join("")
            .trim(),
        );
      return `<w:p><w:pPr><w:pStyle w:val="Heading${b.level}"/></w:pPr>${numbered ? "" : run({ text: `${b.number} `, bold: false, italic: false, superscript: false, subscript: false })}${runs(b.runs, links, notes)}</w:p>`;
    }
    case "paragraph":
      return `<w:p>${runs(b.runs, links, notes)}</w:p>`;
    case "bullet":
    case "ordered":
      // Each level (v4 §2.3) indents one more step of 360 twips, as Word's lists.
      return `<w:p><w:pPr><w:ind w:left="${567 + 360 * b.level}" w:hanging="283"/></w:pPr>${run({ text: `${b.marker} `, bold: false, italic: false, superscript: false, subscript: false })}${runs(b.runs, links, notes)}</w:p>`;
    case "quote":
      return `<w:p><w:pPr><w:ind w:left="709" w:right="709"/></w:pPr>${runs(b.runs, links, notes)}</w:p>`;
    case "code":
      return (
        b.lines
          .map(
            (line) =>
              `<w:p><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="f2f2f2"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/></w:rPr><w:t xml:space="preserve">${xmlEscape(line)}</w:t></w:r></w:p>`,
          )
          .join("") + plain(b.caption, "Caption")
      );
    case "box":
      return (
        `<w:p><w:pPr><w:pBdr><w:top w:val="single" w:sz="4" w:space="4" w:color="808080"/></w:pBdr></w:pPr>${run({ text: b.label, bold: true, italic: false, superscript: false, subscript: false })}</w:p>` +
        b.paragraphs.map((p) => `<w:p>${runs(p, links, notes)}</w:p>`).join("")
      );
    case "formula": {
      const omml = texToOmml(b.tex, false);
      if (omml === null) return plain(`${b.tex}\t(${b.number})`, undefined, "center");
      // The equation stands on the centre tab, its number on the right one, as in Word.
      const tabs = `<w:tabs><w:tab w:val="center" w:pos="${Math.floor(width / 2)}"/><w:tab w:val="right" w:pos="${width}"/></w:tabs>`;
      const tab = "<w:r><w:tab/></w:r>";
      return `<w:p><w:pPr>${tabs}</w:pPr>${tab}${omml}${tab}${run({ text: `(${b.number})`, bold: false, italic: false, superscript: false, subscript: false })}</w:p>`;
    }
    case "pageBreak":
      return '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
    case "table":
    case "image":
      // Written by renderDocx, which knows the text width and the attachments.
      return "";
  }
}

function coverXml(cover: ExportCover, title: string, endsWithSection: boolean): string {
  const lines = [
    cover.institution,
    cover.unit,
    cover.study ?? "",
    "",
    title,
    cover.workType,
    "",
    cover.student,
    cover.mentor,
    "",
    [cover.place, cover.date].filter(Boolean).join(", "),
  ];
  return (
    lines.map((l, i) => plain(l, i === 4 ? "Title" : undefined, "center")).join("") +
    // A landscape first block starts with a section break, which already starts a page.
    (endsWithSection ? "" : '<w:p><w:r><w:br w:type="page"/></w:r></w:p>')
  );
}

const sectionOf = (page: PageSetup, landscape: boolean): string => {
  const [w, h] = landscape
    ? [page.heightTwips, page.widthTwips]
    : [page.widthTwips, page.heightTwips];
  const m = page.marginTwips;
  return `<w:sectPr><w:pgSz w:w="${w}" w:h="${h}"${landscape ? ' w:orient="landscape"' : ""}/><w:pgMar w:top="${m}" w:right="${m}" w:bottom="${m}" w:left="${m}" w:header="709" w:footer="709" w:gutter="0"/></w:sectPr>`;
};

const isLandscape = (b: ExportBlock): boolean =>
  (b.kind === "table" || b.kind === "image") && b.landscape;

/**
 * `images` holds the stored bytes of the attachments of this work. An image is printed only
 * when its bytes match the hash in the document; otherwise its place says it is unavailable.
 */
export function renderDocx(
  model: ExportModel,
  cover: ExportCover,
  page: PageSetup = A4_PAGE,
  images?: ExportImages,
): Uint8Array {
  const links: Links = [];
  const notes: Notes = { xml: [], links: [] };
  const parts: ImagePart[] = [];
  const render = (b: ExportBlock, width: number) =>
    b.kind === "table"
      ? tableXml(b, width)
      : b.kind === "image"
        ? imageXml(b, images, width, parts)
        : block(b, links, notes, width, !!page.layout);
  let mainBody: string;
  let hasFooter = false;
  if (page.layout) {
    const cover0 = coverXml({ ...cover, workType: "" }, cover.workType || model.title, true);
    const result = pagedBody(page, page.layout, cover0, model.blocks, render);
    mainBody = result.xml;
    hasFooter = result.hasFooter;
  } else {
    // The historical version endpoint must reproduce its original bytes.
    let landscape = false;
    const body: string[] = [];
    for (const b of model.blocks) {
      if (isLandscape(b) !== landscape) {
        body.push(`<w:p><w:pPr>${sectionOf(page, landscape)}</w:pPr></w:p>`);
        landscape = !landscape;
      }
      body.push(render(b, (landscape ? page.heightTwips : page.widthTwips) - 2 * page.marginTwips));
    }
    const first = model.blocks[0];
    const cover0 = coverXml(cover, model.title, first !== undefined && isLandscape(first));
    mainBody = cover0 + body.join("") + sectionOf(page, landscape);
  }
  const mathNs = mainBody.includes("<m:oMath") ? ` xmlns:m="${MATH_NS}"` : "";
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  // Parts for footnotes only when the work has one, so a work without stays byte-equal.
  const hasNotes = notes.xml.length > 0;
  const separators =
    '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>';
  const noteParts: [string, string][] = hasNotes
    ? [
        [
          "word/footnotes.xml",
          `${head}<w:footnotes ${NS}>${separators}${notes.xml.join("")}</w:footnotes>`,
        ],
        [
          "word/_rels/footnotes.xml.rels",
          `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${notes.links.map((href, i) => `<Relationship Id="rIdF${i + 1}" Type="${REL}/hyperlink" Target="${xmlEscape(href)}" TargetMode="External"/>`).join("")}</Relationships>`,
        ],
      ]
    : [];
  const styles = (id: string, name: string, props: string) =>
    `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/>${props}</w:style>`;
  const stylesXml = `${head}<w:styles ${NS}>${page.layout ? defaults(page.layout) : ""}${styles("Title", "Title", '<w:rPr><w:b/><w:sz w:val="40"/></w:rPr>')}${[1, 2, 3].map((n) => styles(`Heading${n}`, `heading ${n}`, `<w:pPr><w:keepNext/></w:pPr><w:rPr><w:b/><w:sz w:val="${36 - n * 4}"/></w:rPr>`)).join("")}${styles("Caption", "caption", '<w:rPr><w:i/><w:sz w:val="20"/></w:rPr>')}${hasNotes ? styles("FootnoteText", "footnote text", '<w:rPr><w:sz w:val="20"/></w:rPr>') : ""}</w:styles>`;
  const docRels = `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdS" Type="${REL}/styles" Target="styles.xml"/>${hasFooter ? `<Relationship Id="rIdPage" Type="${REL}/footer" Target="footer1.xml"/>` : ""}${hasNotes ? `<Relationship Id="rIdN" Type="${REL}/footnotes" Target="footnotes.xml"/>` : ""}${links.map((href, i) => `<Relationship Id="rIdL${i + 1}" Type="${REL}/hyperlink" Target="${xmlEscape(href)}" TargetMode="External"/>`).join("")}${parts.map((p, i) => `<Relationship Id="rIdI${i + 1}" Type="${REL}/image" Target="media/${p.name}"/>`).join("")}</Relationships>`;
  const mediaTypes =
    (parts.some((p) => p.type === "png")
      ? '<Default Extension="png" ContentType="image/png"/>'
      : "") +
    (parts.some((p) => p.type === "jpeg")
      ? '<Default Extension="jpg" ContentType="image/jpeg"/>'
      : "");
  const enc = new TextEncoder();
  return writeZip(
    [
      [
        "[Content_Types].xml",
        `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${mediaTypes}<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>${hasFooter ? '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' : ""}${hasNotes ? '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>' : ""}</Types>`,
      ],
      [
        "_rels/.rels",
        `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
      ],
      ["word/_rels/document.xml.rels", docRels],
      ["word/styles.xml", stylesXml],
      [
        "word/document.xml",
        `${head}<w:document ${NS}${mathNs}><w:body>${mainBody}</w:body></w:document>`,
      ],
      ...(hasFooter && page.layout
        ? [["word/footer1.xml", `${head}<w:ftr ${NS}>${footerXml(page.layout)}</w:ftr>`]]
        : []),
      ...noteParts,
    ]
      .map(([name, xml]): ZipEntry => ({ name: name!, data: enc.encode(xml) }))
      .concat(parts.map((p): ZipEntry => ({ name: `word/media/${p.name}`, data: p.bytes }))),
  );
}
