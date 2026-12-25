// The lines of a table in a work of the faculty: of every row and column, unless its official
// instructions ask for none between the columns. Then there are three: above, under the heading row
// and below. The packages of Lekta have no such rule and are taken byte for byte, so the profiles
// are written out here, each with the source in Lekta (data/sources); the words are in
// server/downloads/export/README.md.
export type TableLines = "grid" | "three";

export const THREE_LINES: Readonly<Record<string, string>> = {
  "ffos-psihologija-diplomski": "ffos/ffos-psihologija-diplomski-2015.pdf",
  "ffst-diplomski": "ffst/ffst-predlozak-zavrsnoga-diplomskoga-final.docx",
  "ffst-zavrsni": "ffst/ffst-predlozak-zavrsnoga-diplomskoga-final.docx",
  "ffzg-psihologija-diplomski": "ffzg/ffzg-psihologija-diplomski-2024.docx",
  "ffzg-sociologija-diplomski": "ffzg/ffzg-socio-diplomski-2014.pdf",
  "kifos-diplomski": "kifos/kifos-upute-2024.pdf",
  "kifos-zavrsni": "kifos/kifos-upute-2024.pdf",
  "unizd-psihologija-diplomski": "unizd/unizd-psihologija-upute-diplomski.pdf",
  "unizd-psihologija-zavrsni": "unizd/unizd-psihologija-upute.pdf",
  "unizd-sociologija-diplomski": "unizd/unizd-sociologija-upute-dipr-2014.pdf",
};

export const tableLinesOf = (profileId: string): TableLines =>
  Object.hasOwn(THREE_LINES, profileId) ? "three" : "grid";
