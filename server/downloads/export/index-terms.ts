/** The index of terms and names (v5 §3): Word's XE and INDEX fields, ODF's alphabetical index. */

export type IndexEntry = {
  readonly term: string;
  readonly sub?: string;
  readonly see?: string;
  readonly seeAlso?: string;
};

/** Words of "see" and "see also" before the term they point to. */
export type IndexWords = {
  readonly title: string;
  readonly see: string;
  readonly seeAlso: string;
};

/** The labels of an export that prints no index: only Word and ODT do. */
export function withoutIndex<T extends { readonly index?: IndexWords }>(labels: T): T {
  const plain: { index?: IndexWords } = { ...labels };
  delete plain.index;
  return plain as T;
}

/** What an entry points to, or an empty string. */
export function pointerOf({ see, seeAlso }: IndexEntry, words: IndexWords): string {
  return [see && `${words.see} ${see}`, seeAlso && `${words.seeAlso} ${seeAlso}`]
    .filter(Boolean)
    .join("; ");
}

export type IndexLine = { readonly text: string; readonly below: boolean };

/** The lines of the index: terms in Croatian order, each followed by the entries below it. */
export function indexLines(entries: readonly IndexEntry[], words: IndexWords): IndexLine[] {
  const terms = new Map<string, Map<string, Set<string>>>();
  for (const entry of entries) {
    const subs = terms.get(entry.term) ?? new Map<string, Set<string>>();
    terms.set(entry.term, subs);
    const pointers = subs.get(entry.sub ?? "") ?? new Set<string>();
    subs.set(entry.sub ?? "", pointers);
    const pointer = pointerOf(entry, words);
    if (pointer) pointers.add(pointer);
  }
  const line = (head: string, pointers: Set<string> | undefined, below: boolean): IndexLine => ({
    text: [head, ...(pointers ?? [])].join(", "),
    below,
  });
  const sorted = <T>(map: Map<string, T>) => [...map].sort(([a], [b]) => a.localeCompare(b, "hr"));
  return sorted(terms).flatMap(([term, subs]) => [
    line(term, subs.get(""), false),
    ...sorted(subs)
      .filter(([sub]) => sub !== "")
      .map(([sub, pointers]) => line(sub, pointers, true)),
  ]);
}

/** A backslash, a quote and the colon of a sub-entry, escaped inside a field's quoted text. */
const fieldText = (text: string): string => text.replace(/[\\":]/gu, "\\$&");

const fieldChar = (type: "begin" | "separate" | "end") =>
  `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const instruction = (text: string) =>
  `<w:r><w:instrText xml:space="preserve">${text}</w:instrText></w:r>`;

/** The hidden XE field of one marked occurrence. */
export function xeField(entry: IndexEntry, words: IndexWords, escape: (t: string) => string) {
  const name = [entry.term, ...(entry.sub === undefined ? [] : [entry.sub])]
    .map(fieldText)
    .join(":");
  const field = (tail: string) =>
    fieldChar("begin") + instruction(escape(` XE "${name}"${tail} `)) + fieldChar("end");
  const pointer = pointerOf(entry, words);
  if (!pointer) return field("");
  // `\\t` prints its text instead of the page: "see also" keeps the page in a field of its own.
  const pointed = field(` \\t "${fieldText(pointer)}"`);
  return entry.see === undefined ? field("") + pointed : pointed;
}

/** The paragraphs of the printed list, wrapped in one INDEX field so Word can fill in pages. */
export function indexField(paragraph: string, place: "first" | "middle" | "last" | "only") {
  const begin =
    fieldChar("begin") + instruction(' INDEX \\c "1" \\z "1050" ') + fieldChar("separate");
  let out = paragraph;
  if (place === "first" || place === "only") {
    out = out.replace(/<w:p>(<w:pPr>(?:(?!<\/w:pPr>).)*<\/w:pPr>)?/u, (head) => head + begin);
  }
  if (place === "last" || place === "only") {
    out = out.replace(/<\/w:p>$/u, `${fieldChar("end")}</w:p>`);
  }
  return out;
}
