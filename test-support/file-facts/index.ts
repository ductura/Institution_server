/**
 * Test-only DOCX and ODT packages with invented metadata (PROC-META-SRV). Every file carries
 * an invented person's name and e-mail in each place a real program writes one (dc:creator,
 * cp:lastModifiedBy, w:author, meta:initial-creator), so a test can prove none of them ever
 * passes. No real document or person is used.
 */
import { strToU8, zipSync, type Zippable } from "fflate";

export const PERSON = "Lorem Ipsumović";
export const EMAIL = "lorem.ipsum@primjer.invalid";
export const RSID_VALUES = ["00A1B2C3", "00D4E5F6", "0012AB34"] as const;

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const PKG_R = "http://schemas.openxmlformats.org/package/2006/relationships";
const DOC_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

export type DocxMeta = {
  readonly core?: string | null;
  readonly app?: string | null;
  readonly body?: string;
};

export const DOCX_CORE =
  `${HEAD}<cp:coreProperties xmlns:cp="${PKG_R.replace("relationships", "metadata/core-properties")}" ` +
  'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" ' +
  'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
  `<dc:title>Seminar ${PERSON}</dc:title><dc:creator>${PERSON} (${EMAIL})</dc:creator>` +
  `<cp:lastModifiedBy>${PERSON}</cp:lastModifiedBy><cp:revision>7</cp:revision>` +
  '<dcterms:created xsi:type="dcterms:W3CDTF">2026-11-02T08:15:42Z</dcterms:created>' +
  '<dcterms:modified xsi:type="dcterms:W3CDTF">2026-11-20T21:03:00+01:00</dcterms:modified>' +
  "</cp:coreProperties>";

export const DOCX_APP =
  `${HEAD}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">` +
  `<Template>Normal.dotm</Template><TotalTime>134</TotalTime><Company>${PERSON} d.o.o.</Company>` +
  "<Application>Microsoft Office Word</Application><AppVersion>16.0000</AppVersion></Properties>";

/** Two insertions, one deletion; three distinct rsid values, each by an invented author. */
export const DOCX_BODY =
  `<w:p w:rsidR="${RSID_VALUES[0]}" w:rsidRDefault="${RSID_VALUES[0]}">` +
  `<w:r w:rsidRPr="${RSID_VALUES[1]}"><w:t>Prvi izmišljeni odlomak.</w:t></w:r>` +
  `<w:ins w:id="1" w:author="${PERSON}" w:date="2026-11-03T10:00:00Z"><w:r><w:t> Umetnuto.</w:t></w:r></w:ins>` +
  `<w:del w:id="2" w:author="${EMAIL}" w:date="2026-11-03T10:01:00Z"><w:r w:rsidDel="${RSID_VALUES[2]}"><w:delText>Obrisano.</w:delText></w:r></w:del>` +
  `<w:ins w:id="3" w:author="${PERSON}"><w:r><w:t> Još.</w:t></w:r></w:ins>` +
  "</w:p>";

const rels = (inner: string) => `${HEAD}<Relationships xmlns="${PKG_R}">${inner}</Relationships>`;
const rel = (id: string, type: string, target: string) =>
  `<Relationship Id="${id}" Type="${type}" Target="${target}"/>`;

export function factsDocx(meta: DocxMeta = {}): Uint8Array {
  const types =
    `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    "</Types>";
  const core = meta.core === undefined ? DOCX_CORE : meta.core;
  const app = meta.app === undefined ? DOCX_APP : meta.app;
  const files: Zippable = {
    "[Content_Types].xml": strToU8(types),
    "_rels/.rels": strToU8(
      rels(
        rel("rId1", `${DOC_R}/officeDocument`, "word/document.xml") +
          (core === null
            ? ""
            : rel("rId2", `${PKG_R}/metadata/core-properties`, "docProps/core.xml")) +
          (app === null ? "" : rel("rId3", `${DOC_R}/extended-properties`, "docProps/app.xml")),
      ),
    ),
    "word/document.xml": strToU8(
      `${HEAD}<w:document ${W}><w:body>${meta.body ?? DOCX_BODY}<w:sectPr/></w:body></w:document>`,
    ),
    "word/_rels/document.xml.rels": strToU8(rels("")),
  };
  if (core !== null) files["docProps/core.xml"] = strToU8(core);
  if (app !== null) files["docProps/app.xml"] = strToU8(app);
  return zipSync(files, { level: 6 });
}

const ODT_MIMETYPE = "application/vnd.oasis.opendocument.text";
const ODT_NS =
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ' +
  'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" ' +
  'xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" ' +
  'xmlns:dc="http://purl.org/dc/elements/1.1/"';

export const ODT_META =
  `${HEAD}<office:document-meta ${ODT_NS} office:version="1.3"><office:meta>` +
  `<meta:initial-creator>${PERSON}</meta:initial-creator><dc:creator>${EMAIL}</dc:creator>` +
  "<meta:creation-date>2026-10-30T09:12:05.123456789</meta:creation-date>" +
  "<dc:date>2026-11-21T18:40:00.5</dc:date><meta:editing-cycles>12</meta:editing-cycles>" +
  "<meta:editing-duration>P1DT2H3M59S</meta:editing-duration>" +
  "<meta:generator>LibreOffice/7.6.4.1$Linux_X86_64 LibreOffice_project/e19e193f88cd6c0525a17fb7a176ed8e6a3e2aa1</meta:generator>" +
  "</office:meta></office:document-meta>";

/** Two tracked changes, each with an invented author. */
export const ODT_BODY =
  "<text:tracked-changes>" +
  `<text:changed-region text:id="c1"><text:insertion><office:change-info><dc:creator>${PERSON}</dc:creator>` +
  "<dc:date>2026-11-21T18:00:00</dc:date></office:change-info></text:insertion></text:changed-region>" +
  `<text:changed-region text:id="c2"><text:deletion><office:change-info><dc:creator>${EMAIL}</dc:creator>` +
  "<dc:date>2026-11-21T18:01:00</dc:date></office:change-info><text:p>Obrisano.</text:p></text:deletion></text:changed-region>" +
  "</text:tracked-changes>" +
  '<text:p>Prvi <text:change-start text:change-id="c1"/>izmišljeni<text:change-end text:change-id="c1"/> odlomak.</text:p>';

export function factsOdt(meta: string | null = ODT_META, body = ODT_BODY): Uint8Array {
  const manifest =
    `${HEAD}<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3">` +
    `<manifest:file-entry manifest:full-path="/" manifest:media-type="${ODT_MIMETYPE}"/>` +
    '<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>' +
    "</manifest:manifest>";
  const files: Zippable = {
    mimetype: [strToU8(ODT_MIMETYPE), { level: 0 }],
    "content.xml": strToU8(
      `${HEAD}<office:document-content ${ODT_NS} office:version="1.3"><office:body><office:text>${body}</office:text></office:body></office:document-content>`,
    ),
    "META-INF/manifest.xml": strToU8(manifest),
  };
  if (meta !== null) files["meta.xml"] = strToU8(meta);
  return zipSync(files, { level: 6 });
}
