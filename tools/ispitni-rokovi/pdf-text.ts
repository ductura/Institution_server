import { extractText, getDocumentProxy } from "unpdf";

const MAX_PAGES = 20;

/** Text layer of a PDF, pages joined by a newline. Null when there is none. */
export async function pdfToText(bytes: Uint8Array): Promise<string | null> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  if (pdf.numPages > MAX_PAGES) return null;
  const { text } = await extractText(pdf, { mergePages: true });
  return text.trim() === "" ? null : text;
}
