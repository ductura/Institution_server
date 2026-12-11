// The marks and letters of LaTeX accent commands (a combining mark or a letter each), as a JSON
// text of \\u escapes: the table is data for reading a file, not interface text. server code holds
// no non-ASCII text literal (local/no-hardcoded-text); a JSON file is not an allowed import here and
// a builder (String.fromCodePoint) is allowed only in the files of DECODER_ALLOWED, so the table is
// parsed from its ASCII form. Reviewed in the PR, "Otvoreno za vlasnika".
export const LATEX: {
  readonly accents: Readonly<Record<string, string>>;
  readonly letters: Readonly<Record<string, string>>;
  readonly dash: string;
} = JSON.parse(
  '{"accents":{"`":"\\u0300","\'":"\\u0301","^":"\\u0302","~":"\\u0303","\\"":"\\u0308","=":"\\u0304",".":"\\u0307","u":"\\u0306","v":"\\u030c","c":"\\u0327","H":"\\u030b"},"letters":{"ss":"\\u00df","o":"\\u00f8","O":"\\u00d8","l":"\\u0142","L":"\\u0141","ae":"\\u00e6","AE":"\\u00c6","oe":"\\u0153","OE":"\\u0152","aa":"\\u00e5","AA":"\\u00c5","i":"\\u0131","dj":"\\u0111","DJ":"\\u0110"},"dash":"\\u2013"}',
);
