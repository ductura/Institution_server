// The short names of works in the footnote system, "Autor, nav. dj." or "Autor, Naslov, nav. dj.". The same
// rules stand in ductura/Institution_front_web_chrome; the shared examples hold them together. Pure.
import type { CitationStyle } from "./style.ts";
import type { Author, Source } from "./types.ts";

function shortName(author: Author): string {
  return author.kind === "person"
    ? author.family.trim()
    : author.acronym?.trim() || author.name.trim();
}

function authorsShort(source: Source, style: CitationStyle): string {
  const names = source.authors.map(shortName);
  const t = style.inText;
  if (names.length > t.maxNamedAuthors) return `${names[0]}${t.manyAuthorsSuffix}`;
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")}${t.twoAuthorsJoiner}${names[names.length - 1]}`;
}

/**
 * How a repeated note names each cited work: the author alone, as printed, and with the title when the
 * document cites another work whose author prints the same (DAN-1685). Where two such works also share
 * the title, the year follows; that last step is our own rule, no faculty prescribes it. Works equal in
 * all three read the same. A document always has an author and a year (validate-sources).
 */
export function shortWorkNames(
  cited: ReadonlyMap<string, Source>,
  style: CitationStyle,
): ReadonlyMap<string, string> {
  const works = [...cited].map(([id, source]) => {
    const author = authorsShort(source, style);
    const titled = join(author, withoutPeriod(source.title));
    return { id, author, titled, dated: join(titled, `${source.year}.`) };
  });
  const count = (key: (work: (typeof works)[number]) => string) => {
    const counts = new Map<string, number>();
    for (const work of works) counts.set(same(key(work)), (counts.get(same(key(work))) ?? 0) + 1);
    return (work: (typeof works)[number]) => counts.get(same(key(work)))! > 1;
  };
  const sharesAuthor = count((work) => work.author);
  const sharesTitle = count((work) => work.titled);
  return new Map(
    works.map((work) => [
      work.id,
      sharesTitle(work) ? work.dated : sharesAuthor(work) ? work.titled : work.author,
    ]),
  );
}

/** Two printed names a reader cannot tell apart. */
const same = (text: string): string => text.normalize("NFC").replace(/\s+/gu, " ").trim();

/** A title that ends in "." loses it, so that no ".," is written; an ellipsis stays. */
function withoutPeriod(title: string): string {
  const text = title.trim();
  return text.endsWith(".") && !text.endsWith("..") ? text.slice(0, -1) : text;
}

/** "Naslov, nav. dj.", but "Naslov? nav. dj.": no comma after a mark that already ends the title. */
export function join(text: string, next: string): string {
  return /(?:[?!…]|\.\.)$/u.test(text) ? `${text} ${next}` : `${text}, ${next}`;
}
