// ED-NOV-21-SRV: the Content-Disposition of an exported work. The student's own
// work is named by the rule of the repository; for another reader, without a
// name reader, or when it fails, the file keeps the plain name "rad". The name
// is never a reason to refuse an export.
import type { WorkFileNameFacts, WorkFileNameReader } from "../../database/index.ts";
import { attachmentOf, exportFileName } from "../../downloads/index.ts";
import { reportServerError } from "../index.ts";

export async function dispositionOf(
  name: WorkFileNameReader | undefined,
  asked: {
    token: string;
    documentId: string;
    /** The fields of the export; their title is the title of the file. */
    fields: { readonly title: string };
    /** The words for the kinds of work, from the locale. */
    words: Readonly<Record<WorkFileNameFacts["workType"], string>>;
    requestId: string;
    route: string;
  },
  extension: "docx" | "odt",
): Promise<string> {
  const plain = `attachment; filename="rad.${extension}"`;
  if (name === undefined) return plain;
  try {
    const facts = await name(asked.token, asked.documentId);
    if (facts === null) return plain;
    const workType = asked.words[facts.workType];
    return attachmentOf(
      exportFileName({ ...facts, workType, title: asked.fields.title }, extension),
    );
  } catch (error) {
    reportServerError("route", error, asked.requestId, asked.route);
    return plain;
  }
}
