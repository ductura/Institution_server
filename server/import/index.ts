// Import of files into a work (SRV-1803, M8.2; ADR docs/adr/import-contract.md).
// Readers for DOCX, PDF and ODT (ADR docs/adr/import-manifest-v2.md) and the
// previews they build. Who may import and the record of the import are the
// database's (server/database/import).
export {
  prepareDocxImport,
  prepareDocxImportV4,
  readDocx,
  readDocxV4,
  type DocxImportPrepared,
  type DocxImportPreparedV4,
  type DocxImportPreview,
  type DocxImportPreviewV4,
  type DocxRead,
  type DocxReadV4,
  type ExtractedImage,
  type ImageAttachment,
  type ImportComments,
} from "./docx/index.ts";
export { importFormatOf, type ImportReaderFormat } from "./format.ts";
export { hasOdtSignature, prepareOdtImportV5, readOdt, type OdtRead } from "./odt/index.ts";
export { hasPdfHeader, preparePdfImport } from "./pdf/index.ts";
// ARH-S9b: the ids of an import read from the request key of the press that sent it.
export { requestIds, seededUuid, type RequestIds } from "./request-ids/index.ts";
// PROC-META-SRV: the technical facts the file states about itself, apart from the manifest.
export { NO_FILE_FACTS, readFileFacts } from "./file-facts/index.ts";
// SLIKA-SVG-SRV: an uploaded SVG written again from an allow-list, nothing that runs or fetches.
export { sanitizeSvg, SVG_MAX_BYTES, type SvgSanitized } from "./svg/index.ts";
// UVOZ-TEX-MD-SRV: Markdown and LaTeX read into a document v4 (reader only; the route and the
// manifest for these formats are a contract decision and are not part of this step).
export { readMarkdown, type MarkdownRead } from "./markdown/index.ts";
export { readTex, type TexRead } from "./tex/index.ts";
export type { BuildOptions, TextImportRead } from "./text/index.ts";
// UVOZ-VECI-PROJEKTNI-SRV: size limits per faculty and work type.
export * from "./size-limits/index.ts";
// TEH-151: packages that are stored but never opened, and which refusals are about size.
export * from "./package-check/index.ts";
export { inspectStudio } from "./studio.ts";
