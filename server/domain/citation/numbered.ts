import { CitationInputError } from "./types.ts";
import { formatNumberedBibliographyEntry as formatNumberedBase } from "./format.ts";
import { formatIeeeBibliographyEntry } from "./ieee.ts";
import type { CitationStyle } from "./style.ts";
import type { IncompleteSource } from "./types.ts";

/** The style whose list line is the IEEE form (see ./ieee); every other style keeps the shared line. */
const IEEE_FACULTY = "ieee";

/** A list entry led by its number: `[3] ...` or `3. ...`. The IEEE style has its own line; the others are unchanged. */
export function formatNumberedBibliographyEntry(
  number: number,
  source: IncompleteSource,
  style: CitationStyle,
  incomplete?: string,
): string {
  if (style.faculty !== IEEE_FACULTY) return formatNumberedBase(number, source, style, incomplete);
  if (style.numeric === undefined) throw new CitationInputError("the style is not numeric");
  const marker = style.numeric.listMarker === "bracket" ? `[${number}]` : `${number}.`;
  return `${marker} ${formatIeeeBibliographyEntry(source, style, incomplete)}`;
}
