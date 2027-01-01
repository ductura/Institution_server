// LEKTA-IZVOZ-VERZIJE (DAN-1677): the saved text of one version of a work without any rule of
// the faculty, for a version whose formatting rules were not recorded. A ZIP of two files:
// rad.json holds the exact stored bytes, so its SHA-256 is the artifact hash of the submission
// of that version; rad.txt is the same text for reading. The caller has already checked access.
import { createHash } from "node:crypto";

import { validateVersionedDocument, type CanonicalDocumentV5 } from "../../domain/index.ts";
import { withoutIndex } from "./index-terms.ts";
import { buildExportModel, type ExportBlock, type ExportLabels, type ExportRun } from "./model.ts";
import { writeZip } from "./zip.ts";

/** The words of rad.txt; the caller takes them from the message catalogue. */
export type SavedTextLabels = {
  readonly exact: string;
  readonly formatting: string;
  readonly references: string;
  readonly notText: string;
  readonly note: string;
  readonly notes: string;
  readonly sources: string;
  readonly imageLeftOut: string;
};

export type WorkText = {
  readonly bytes: Uint8Array;
  /** SHA-256 of rad.json, lowercase hex. */
  readonly textSha256: string;
};

/** The stored text as the newest text document, or null for slides, a spreadsheet or no document. */
function documentOf(body: string): CanonicalDocumentV5 | null {
  let stored: unknown;
  try {
    stored = JSON.parse(body);
  } catch {
    return null;
  }
  const checked = validateVersionedDocument(stored);
  // v5 has every block of v1 to v4, and only v5 names its citations and cross references.
  return checked.ok
    ? ({ sources: [], ...checked.doc, schemaVersion: 5 } as unknown as CanonicalDocumentV5)
    : null;
}

function readable(document: CanonicalDocumentV5, labels: ExportLabels, words: SavedTextLabels) {
  // No rule of the faculty is read here, so no style either: a citation is the number of its source.
  const { blocks } = buildExportModel(document, withoutIndex(labels), { kind: "legacy" });
  const notes: string[] = [];
  const textOf = (runs: readonly ExportRun[]): string =>
    runs
      .map((run) => {
        if (run.footnote === undefined) return run.text;
        const { number } = run.footnote;
        notes.push(`${number}. ${textOf(run.footnote.runs)}`);
        return ` [${words.note} ${number}]`;
      })
      .join("");
  const linesOf = (block: ExportBlock): string | string[] => {
    switch (block.kind) {
      case "heading":
        return [block.number, textOf(block.runs)].filter(Boolean).join(" ");
      case "paragraph":
      case "quote":
        return textOf(block.runs);
      case "bullet":
      case "ordered":
        return `${"  ".repeat(block.level)}${block.marker} ${textOf(block.runs)}`;
      case "code":
        return [block.caption, ...block.lines].join("\n");
      case "music":
        return [block.label, ...block.lines].join("\n");
      case "box":
        return [block.label, ...block.paragraphs.map(textOf)].join("\n");
      case "formula":
        return `${block.tex} (${block.letter ?? ""}${block.number})`;
      case "table":
        return [
          block.caption,
          ...block.rows.map((row) => row.join("\t")),
          ...(block.note === undefined ? [] : [block.note]),
          ...(block.source === undefined ? [] : [block.source]),
        ].join("\n");
      case "image":
        return [
          `${block.caption} [${words.imageLeftOut}]`,
          ...(block.alt === undefined ? [] : [block.alt]),
          ...(block.source === undefined ? [] : [block.source]),
        ].join("\n");
      case "imageGroup":
        // One line for each image, as for each node; the title of the figure ends the last one.
        return block.items.map((item, i) =>
          [linesOf(item), ...(i === block.items.length - 1 ? [block.caption] : [])].join("\n"),
        );
      case "pageBreak":
      case "horizontalRule":
        return "";
    }
  };
  // The model gives one block for each node, then one paragraph for each cited source.
  const lines = blocks.flatMap(linesOf);
  const text = lines.slice(0, document.nodes.length);
  const sources = lines.slice(document.nodes.length);
  return [
    words.formatting,
    ...(sources.length === 0 ? [] : [words.references]),
    ...Object.values(document.cover ?? {}),
    ...text,
    ...(notes.length === 0 ? [] : [words.notes, ...notes]),
    ...(sources.length === 0 ? [] : [words.sources, ...sources]),
  ];
}

export function renderWorkText(
  body: string,
  labels: ExportLabels,
  words: SavedTextLabels,
): WorkText {
  const exact = Buffer.from(body, "utf8");
  const document = documentOf(body);
  const shown = [
    words.exact,
    ...(document === null ? [words.notText] : readable(document, labels, words)),
  ];
  return {
    bytes: writeZip([
      { name: "rad.json", data: exact },
      { name: "rad.txt", data: Buffer.from(`${shown.join("\n\n")}\n`, "utf8") },
    ]),
    textSha256: createHash("sha256").update(exact).digest("hex"),
  };
}
