// The citation styles the server prints, keyed by the ids of the setting citation.style. The files
// are the ones the sheet formats with, byte for byte (examples.test.ts). `fusnote` has no file of
// its own: its notes are worded with the FPZG entry, as on the sheet.
import fpzg from "./fpzg/citation.json" with { type: "json" };
import { parseCitationStyle, type CitationStyle } from "./style.ts";
import apa from "./styles/apa.json" with { type: "json" };
import chicago from "./styles/chicago.json" with { type: "json" };
import ieee from "./styles/ieee.json" with { type: "json" };
import vancouver from "./styles/vancouver.json" with { type: "json" };

export const PRINTED_STYLE_IDS = [
  "fpzg",
  "apa",
  "chicago",
  "ieee",
  "vancouver",
  "fusnote",
] as const;
export type PrintedStyleId = (typeof PRINTED_STYLE_IDS)[number];

const FPZG = parseCitationStyle(fpzg);

export const PRINTED_STYLES: Readonly<Record<PrintedStyleId, CitationStyle>> = Object.freeze({
  fpzg: FPZG,
  apa: parseCitationStyle(apa),
  chicago: parseCitationStyle(chicago),
  ieee: parseCitationStyle(ieee),
  vancouver: parseCitationStyle(vancouver),
  fusnote: FPZG,
});
