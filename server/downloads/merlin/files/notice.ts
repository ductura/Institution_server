// The notice that stands in place of a submitted work the roster has no PDF
// and DOCX of. Slides and a sheet are named as what they are; a text whose
// files could not be made (a newer version, an unreadable document, a failed
// export) says exactly that and sends the reader to support, never that the
// kind of the work is the cause. One such work must not take the roster of the whole assignment
// down, and it must never be left out silently: its row names these two files,
// whose name and first sentence both say that they are not the submitted work.
// The notice carries no word about the student.
import { SHEET_KIND, SLIDES_DOCUMENT_KIND } from "../../../domain/index.ts";
import { renderDocx, type ExportModel } from "../../export/index.ts";

import { renderWorkPdf, type WorkFiles } from "./render.ts";

/** A kind of work that has no PDF and DOCX by its nature. */
export type NoticeWorkKind = "slides" | "sheet";
export type NoticeKind = NoticeWorkKind | "notMade";

export type NoticeLabels = {
  /** Starts the name of a notice, so the name alone says it is not the work. */
  readonly fileNamePrefix: string;
  /** The first sentence: this file is not the submitted work. */
  readonly notTheWork: string;
  /** What was submitted, one sentence per kind. */
  readonly kinds: Readonly<Record<NoticeWorkKind, string>>;
  /** The files of a text could not be made; the reader should tell support. */
  readonly notMade: string;
  /** Where slides or a sheet are read. */
  readonly whereToRead: string;
};

/** The kind of a stored body that is not a valid text, from its own marker. */
export function noticeKindOf(body: string): NoticeKind {
  let stored: unknown;
  try {
    stored = JSON.parse(body);
  } catch {
    return "notMade";
  }
  if (typeof stored !== "object" || stored === null) return "notMade";
  const { documentKind, kind } = stored as { documentKind?: unknown; kind?: unknown };
  if (documentKind === SLIDES_DOCUMENT_KIND) return "slides";
  return kind === SHEET_KIND ? "sheet" : "notMade";
}

/** The notice as a PDF and a DOCX; the same kind and labels give the same bytes. */
export async function renderNoticeFiles(
  kind: NoticeKind,
  labels: NoticeLabels,
): Promise<WorkFiles> {
  const plain = { bold: false, italic: false, superscript: false, subscript: false };
  const said = kind === "notMade" ? [labels.notMade] : [labels.kinds[kind], labels.whereToRead];
  const model: ExportModel = {
    title: "",
    blocks: [labels.notTheWork, ...said].map((text) => ({
      kind: "paragraph",
      runs: [{ text, ...plain }],
    })),
  };
  const cover = { institution: "", unit: "", workType: "", student: "", mentor: "" };
  return { pdf: await renderWorkPdf(model, ""), docx: renderDocx(model, cover) };
}
