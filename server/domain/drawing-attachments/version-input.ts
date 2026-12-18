// The words of a drawing version (PRILOG-CRTEZ-VERZIJE-SRV): the title of the
// drawing and the short summary of what a version changed. The database checks
// the same shape again (institution.research_attachment_text_ok, migration
// 20261224600000). Here text is trimmed, so the database only sees the
// trimmed form; the file name is the research attachments' rule.

import { isResearchAttachmentFileName } from "../research-attachments/index.ts";

import { type DrawingFormat, extensionOf } from "./file-format.ts";

export const DRAWING_TEXT_LIMITS = { title: 200, summary: 500 } as const;

function hasControl(text: string): boolean {
  return [...text].some((char) => {
    const code = char.codePointAt(0)!;
    return code < 0x20 || (code >= 0x7f && code <= 0x9f);
  });
}

/** The trimmed text when it has 1 to max characters and no control character; otherwise undefined. */
export function drawingText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  const length = [...text].length;
  return length >= 1 && length <= max && !hasControl(text) ? text : undefined;
}

/** Whether the file name is valid and ends in the extension of the format its bytes are. */
export function drawingFileNameFits(fileName: unknown, format: DrawingFormat): fileName is string {
  return isResearchAttachmentFileName(fileName) && extensionOf(fileName) === format;
}
