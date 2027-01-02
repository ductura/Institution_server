/**
 * The name of a downloaded work by the rule of the repository (ED-NOV-21-SRV):
 * author, year, kind of work and title, joined by "_", the words of one part by "-".
 * Diacritics stay; the header carries them in `filename*` (RFC 5987) beside an
 * ASCII `filename` for a client that does not read it.
 */
export type FileNameFacts = {
  readonly author: string | null;
  readonly year: number;
  /** The word for the kind of work, from the locale. */
  readonly workType: string;
  readonly title: string;
};

/** A name of a file holds 255 bytes on common systems; this leaves room for a suffix. */
const NAME_BYTES = 200;

const byteLength = (text: string): number => Buffer.byteLength(text, "utf8");

/** Letters, digits and "-" of any script; everything else separates words. */
const wordsOf = (text: string): string =>
  text
    .normalize("NFC")
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean)
    .join("-");

/** The text cut to so many bytes between code points, without a "-" left at the end. */
function cut(text: string, bytes: number): string {
  let kept = "";
  for (const point of text) {
    if (byteLength(kept + point) > bytes) break;
    kept += point;
  }
  return kept.replace(/-+$/u, "");
}

/** The name with its extension; a part that has no letter or digit is left out. */
export function exportFileName(facts: FileNameFacts, extension: string): string {
  const author = wordsOf(facts.author ?? "");
  const title = wordsOf(facts.title);
  const year = String(facts.year);
  const workType = wordsOf(facts.workType);
  // Reserve the longest suffix for either download so the stems agree.
  const stemBytes = NAME_BYTES - Math.max(byteLength(".docx"), byteLength(`.${extension}`));
  const separators = [author, workType, title].filter(Boolean).length;
  const room = stemBytes - byteLength(year) - separators;
  // Even an unexpectedly long locale label must leave one UTF-8 code point
  // for each nonempty free-text part. Short parts give the other their space.
  const kind = cut(workType, room - 4 * [author, title].filter(Boolean).length);
  const shared = room - byteLength(kind);
  const titleReserve = Math.min(byteLength(title), Math.floor(shared / 2));
  const by = cut(author, shared - titleReserve);
  const subject = cut(title, shared - byteLength(by));
  return `${[by, year, kind, subject].filter(Boolean).join("_")}.${extension}`;
}

/** "č" as "c" and "đ" as "d"; a letter of another script becomes "-". */
const asciiOf = (name: string): string =>
  name
    .replace(/\u0111/gu, "d")
    .replace(/\u0110/gu, "D")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^A-Za-z0-9._-]/gu, "-");

/** The value of Content-Disposition of a download; `name` is one of exportFileName. */
export function attachmentOf(name: string): string {
  const ascii = asciiOf(name);
  if (ascii === name) return `attachment; filename="${name}"`;
  // encodeURIComponent leaves these, which RFC 5987 does not allow in the value.
  const encoded = encodeURIComponent(name).replace(
    /['()*]/gu,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
