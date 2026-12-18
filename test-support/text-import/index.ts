// Shared by the Markdown and LaTeX reader tests: invented input only (UVOZ-TEX-MD-SRV).
import type { DocumentSource, SourceId } from "../../server/domain/index.ts";

export const enc = (text: string) => new TextEncoder().encode(text);

/** Deterministic node ids, so two runs of the same file can be compared byte for byte. */
export function counterUuid(): () => string {
  let n = 0;
  return () => {
    n += 1;
    return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  };
}

export const SOURCE_KEY: DocumentSource = {
  id: "11111111-1111-4111-8111-111111111111" as SourceId,
  type: "book",
  authors: [{ kind: "person", family: "Primjer", given: "Ana" }],
  year: 2020,
  title: "Izmisljena knjiga",
  place: "Zagreb",
  publisher: "Izdavac primjer",
};
