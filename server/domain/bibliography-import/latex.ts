// The marks and letters of LaTeX accent commands, as code points: the table is technical data for
// decoding a BibTeX file, not interface text. This file is the one place in the importer allowed
// String.fromCodePoint (DECODER_ALLOWED, owner decision O1 of 11 Dec 2026 on #1502), and only on a
// number from the table below; RIS and CSL JSON are never decoded through it.
const ACCENT_CODES: readonly (readonly [string, number])[] = [
  ["`", 0x0300], // grave
  ["'", 0x0301], // acute (c to c-acute)
  ["^", 0x0302], // circumflex
  ["~", 0x0303], // tilde
  ['"', 0x0308], // diaeresis
  ["=", 0x0304], // macron
  [".", 0x0307], // dot above
  ["u", 0x0306], // breve
  ["v", 0x030c], // caron (c, s, z to their caron forms)
  ["c", 0x0327], // cedilla
  ["H", 0x030b], // double acute
];

const LETTER_CODES: readonly (readonly [string, number])[] = [
  ["ss", 0x00df],
  ["o", 0x00f8],
  ["O", 0x00d8],
  ["l", 0x0142],
  ["L", 0x0141],
  ["ae", 0x00e6],
  ["AE", 0x00c6],
  ["oe", 0x0153],
  ["OE", 0x0152],
  ["aa", 0x00e5],
  ["AA", 0x00c5],
  ["i", 0x0131],
  ["dj", 0x0111],
  ["DJ", 0x0110],
];

const EN_DASH = 0x2013;

// Command name to character; a Map, since LaTeX names (H, DJ) are not identifiers of code.
const decode = (codes: readonly (readonly [string, number])[]): ReadonlyMap<string, string> =>
  new Map(codes.map(([name, code]) => [name, String.fromCodePoint(code)]));

export const LATEX: {
  readonly accents: ReadonlyMap<string, string>;
  readonly letters: ReadonlyMap<string, string>;
  readonly dash: string;
} = Object.freeze({
  accents: decode(ACCENT_CODES),
  letters: decode(LETTER_CODES),
  dash: String.fromCodePoint(EN_DASH),
});
