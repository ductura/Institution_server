// The notice that stands in place of a submitted work the roster has no PDF
// and DOCX of (slides, a sheet, a text of a newer version, an unreadable
// document). One such work must not take the roster of the whole assignment
// down, and it must never be left out silently: its row names these two files,
// whose name and first sentence both say that they are not the submitted work.
// The notice carries no word about the student.
import { SHEET_KIND, SLIDES_DOCUMENT_KIND } from "../../../domain/index.ts";
import { renderDocx, type ExportModel } from "../../export/index.ts";

import { renderWorkPdf, type WorkFiles } from "./render.ts";

export type NoticeKind = "slides" | "sheet" | "newerText" | "unreadable";

export type NoticeLabels = {
  /** Starts the name of a notice, so the name alone says it is not the work. */
  readonly fileNamePrefix: string;
  /** The first sentence: this file is not the submitted work. */
  readonly notTheWork: string;
  /** What was submitted, one sentence per kind. */
  readonly kinds: Readonly<Record<NoticeKind, string>>;
  /** Where the work is read. */
  readonly whereToRead: string;
};

/** The kind of a stored body that is not an exportable text, from its own marker. */
export function noticeKindOf(body: string): NoticeKind {
  let stored: unknown;
  try {
    stored = JSON.parse(body);
  } catch {
    return "unreadable";
  }
  if (typeof stored !== "object" || stored === null) return "unreadable";
  const { documentKind, kind } = stored as { documentKind?: unknown; kind?: unknown };
  if (documentKind === SLIDES_DOCUMENT_KIND) return "slides";
  return kind === SHEET_KIND ? "sheet" : "unreadable";
}

/** The notice as a PDF and a DOCX; the same kind and labels give the same bytes. */
export async function renderNoticeFiles(
  kind: NoticeKind,
  labels: NoticeLabels,
): Promise<WorkFiles> {
  const plain = { bold: false, italic: false, superscript: false, subscript: false };
  const model: ExportModel = {
    title: "",
    blocks: [labels.notTheWork, labels.kinds[kind], labels.whereToRead].map((text) => ({
      kind: "paragraph",
      runs: [{ text, ...plain }],
    })),
  };
  const cover = { institution: "", unit: "", workType: "", student: "", mentor: "" };
  return { pdf: await renderWorkPdf(model, ""), docx: renderDocx(model, cover) };
}
