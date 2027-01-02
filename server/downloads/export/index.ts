// Public interface of server/downloads/export; other areas import only this file.
export { texToOmml } from "./omml.ts";
export { A4_PAGE, renderDocx, type ExportCover, type PageSetup } from "./docx.ts";
export {
  buildExportModel,
  type PrintedFacts,
  CHECKBOX_MARKERS,
  type ExportBlock,
  type ExportLabels,
  type ExportModel,
  type ExportRun,
  type Layout,
} from "./model.ts";
export {
  renderSnapshotDocx,
  renderWorkDocx,
  renderWorkDocxWithImages,
  type WorkImageLoader,
  type WorkDocx,
  type WorkDocxInput,
} from "./work-docx.ts";
export {
  placeComments,
  type CommentLabels,
  type CommentsInput,
  type PlacedComments,
} from "./comments.ts";
export {
  hasListedSources,
  highlightsOf,
  styledCitations,
  uncitedOf,
  type UncitedSources,
} from "./uncited.ts";
export {
  printOptionsOf,
  PRINT_PAGES_PATTERN,
  type PageRange,
  type PdfPrintQuery,
} from "./print.ts";
// The columns and the stripes of a table, for the PDF of the Merlin package.
export { cellPlacesOf, type CellPlace } from "./table-align.ts";
export { gridOf, STRIPE_FILL, textsUnder } from "./docx-table.ts";
// ED-PAPIR-WORD-SRV: the page of the faculty's rules for the DOCX and ODT of a work.
export { pageSetupOf, pageShapeOf } from "./faculty-page.ts";
export { renderOdt, ODT_TYPE } from "./odt.ts";
export { renderWorkOdt, type WorkOdt } from "./work-odt.ts";
export { abbreviationList, type Abbreviation } from "./abbreviation-list.ts";
export { captionLists, captionListsOf, type CaptionListKind } from "./caption-lists.ts";
export { renderWorkText, type SavedTextLabels, type WorkText } from "./work-text.ts";
export {
  renderSheetXlsx,
  sheetXlsxBytes,
  XLSX_TYPE,
  type SheetXlsx,
  type SheetXlsxInput,
} from "./sheet-xlsx.ts";
export { type ExportImageFile, type ExportImages } from "./image.ts";
export { writeZip, type ZipEntry } from "./zip.ts";
export { plainDecimal, renderSheetCsv, renderSheetCsvOfText, type SheetCsv } from "./sheet-csv.ts";
export {
  buildSlidesExportModel,
  type SlidesExportBlock,
  type SlidesExportLabels,
  type SlidesExportModel,
  type SlidesExportRegion,
  type SlidesExportSlide,
} from "./slides-model.ts";
export { renderSlidesPptx, type SlidesPptx, type SlidesPptxInput } from "./pptx.ts";
export { withoutIndex } from "./index-terms.ts";
export { attachmentOf, exportFileName, type FileNameFacts } from "./file-name.ts";
