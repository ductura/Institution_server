// RAZ-4-ULOGE-SRV: the text blocks of a work for the sentence roles. The same
// blocks, in the same order and with the same text, as the teacher's fast path
// (server/teacher/fast-path.ts): a v2+ citation becomes its FPZG in-text form,
// so a sentence with a source is seen with its source. Block numbers and
// offsets are therefore the teacher's view of the work.
import {
  FPZG_CITATION_STYLE,
  textBlocksOf,
  type TextBlock,
  type VersionedDocument,
} from "../domain/index.ts";
import { workExportHr } from "../../locales/index.ts";

const CITATION_RENDERING = {
  style: FPZG_CITATION_STYLE,
  orphanMark: "[?]",
  viaJoiner: workExportHr.citationViaJoiner,
};

/** The text blocks of a verified document, in document order. */
export function workTextBlocks(document: VersionedDocument): TextBlock[] {
  switch (document.schemaVersion) {
    case 1:
      return textBlocksOf(document);
    case 2:
      return textBlocksOf(document, CITATION_RENDERING);
    case 3:
      return textBlocksOf(document, CITATION_RENDERING);
    case 4:
      return textBlocksOf(document, CITATION_RENDERING);
  }
}
