// Text from outside is normalized here. It is taken as written or refused by the caller; nothing
// is cut or changed to make it fit.

/** Most combining characters in a row. No written language comes near it. */
export const MAX_COMBINING_MARKS = 1000;

/** Thrown for text over the bound; the caller answers with a refusal of its own. */
export class TextOutOfBounds extends Error {}

// The characters NFC may join to the one before them.
const MARK = "[\\p{M}\\u1161-\\u1175\\u11A8-\\u11C2\\u{16D67}\\u{16D68}]";
const MARKS = new RegExp(`${MARK}{2,${MAX_COMBINING_MARKS + 1}}`, "gu");

/** Whether the text is within the bound; one pass. */
export function isBounded(text: string): boolean {
  for (const [marks] of text.matchAll(MARKS)) {
    // A mark may be two UTF-16 units, so the units only say which runs to count.
    if (marks.length > MAX_COMBINING_MARKS && [...marks].length > MAX_COMBINING_MARKS) {
      return false;
    }
  }
  return true;
}

/** The text itself, when it is within the bound. */
export function bounded(text: string): string {
  if (!isBounded(text)) throw new TextOutOfBounds();
  return text;
}

/** The text in NFC, when it is within the bound. */
export const nfcOf = (text: string): string => bounded(text).normalize("NFC");
