// The lines and the height a text takes, estimated from above for the widest usual font.
/** The widths of characters in shares of the size, not smaller than in Times New Roman or Arial. */
const NARROW = /[ijltfrI .,;:!'()|-]/u;
const WIDE = /[mwMW@%]/u;
const CAPITAL = /\p{Lu}/u;
const ORDINARY = /[\p{Ll}\d]/u;
const shareOf = (char: string): number => {
  if (NARROW.test(char)) return 0.36;
  if (WIDE.test(char)) return 1;
  if (CAPITAL.test(char)) return 0.82;
  return ORDINARY.test(char) ? 0.6 : 1;
};
/** The line of a font at one spacing. */
export const FONT_LINE = 1.25;

/** Lines of a text that divides after each match of `after`; a longer piece divides anywhere. */
function linesWith(text: string, after: RegExp, room: number): number {
  let lines = 1;
  let used = 0;
  const next = (): void => {
    lines += 1;
    used = 0;
  };
  for (const piece of text.split(after)) {
    const width = [...piece.trimEnd()].reduce((all, char) => all + shareOf(char), 0);
    if (used > 0 && used + width > room) next();
    for (const char of piece) {
      // Only whole characters stand on a line, and at least one.
      if (width > room && used > 0 && used + shareOf(char) > room) next();
      used += shareOf(char);
    }
  }
  return lines;
}

/** Word and LibreOffice also divide after a hyphen and some other signs, which can leave more of a
 * line empty. */
export const linesOf = (text: string, room: number): number =>
  Math.max(linesWith(text, /(?<= )/u, room), linesWith(text, /(?<=[^\p{L}\p{N}\p{M}])/u, room));
