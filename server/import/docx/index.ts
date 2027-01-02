export { prepareDocxImport, type DocxImportPrepared, type DocxImportPreview } from "./prepare.ts";
export { readDocx, type DocxRead } from "./read-docx.ts";
// The container and XML readers and the joining of text, shared with the ODT reader (../odt).
export { inlineOf, W_NS } from "./convert.ts";
export {
  attributeOf,
  elementsOf,
  readXml,
  walk,
  XML_MAX_ELEMENTS,
  type XmlElement,
} from "./xml.ts";
export { openZip, type ZipArchive } from "./zip.ts";
// The v4 reader (UVOZ-DOCX-FUSNOTE-SRV): footnotes, tables and what was left out.
export {
  prepareDocxImportV4,
  previewOf,
  type DocxImportPreparedV4,
  type DocxImportPreviewV4,
} from "./prepare-v4.ts";
export { finishRead, readDocxV4, type DocxReadV4 } from "./read-docx-v4.ts";
export { convertDocumentV4 } from "./convert-v4.ts";
export { NO_COMMENTS } from "./comments.ts";
export type { DocxParts } from "./package.ts";
// UVOZ-SLIKA: the pictures of a DOCX and the attachment a stored one gets.
export type { ExtractedImage, ImageAttachment } from "./convert-v4.ts";
// ED-POB-36-SRV: the comments as points for the student.
export type { ImportComments } from "./comments.ts";
