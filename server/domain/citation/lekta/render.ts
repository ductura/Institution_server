// The template language of Lekta's citation specs, ported from Lekta (src/citations/spec-render.ts
// and citation-spec.ts, the owner's own code). `[[ ... ]]` is dropped when every field in it is
// empty; an empty field takes with it only what belongs to it: its label, emptied brackets and one of
// two separators. `vectors.json` holds what Lekta itself printed, so the two cannot drift apart. Pure.
import words from "./words.json" with { type: "json" };

const TEMPLATE_KEYS = [
  "authors",
  "authorsShort",
  "year",
  "title",
  "container",
  "editor",
  "place",
  "publisher",
  "volume",
  "issue",
  "pages",
  "url",
  "doi",
  "doiUrl",
  "link",
  "accessed",
  "institution",
  "n",
  "published",
];
// Private use characters (`words.json`) stand for the fields while the text around the empty ones is
// cleaned, so no rule can touch what the student typed.
const { fieldMarks: FULL, emptyMarks: NONE } = words;
const full = (key: string) => FULL[TEMPLATE_KEYS.indexOf(key)]!;
const none = (key: string) => NONE[TEMPLATE_KEYS.indexOf(key)]!;
const E = `[${NONE}]`;
const S = "[\\s.,;:]*";
const re = (source: string, flags = "gu") => new RegExp(source, flags);

const RULES: [RegExp, string][] = [
  [re(`["„“']${none("title")}[.,]?["”“']`), none("title")],
  [re(`${none("editor")},?\\s*${words.editorLabelAfter}`, "giu"), none("editor")],
  [re(`${words.accessedBeforeUrl} ${none("accessed")},?\\s*(?=sa ${full("url")})`), "$1 "],
  ...Object.entries(words.labelBefore).map(([key, label]): [RegExp, string] => [
    re(`(?<!\\p{L})${label}\\s*${none(key)}`, "giu"),
    none(key),
  ]),
  [
    re(`(?<!\\p{L})(?:U|u|In|in|V):?\\s*(?:${none("editor")}[\\s,]*)?${none("container")}`),
    none("container"),
  ],
  [re(`((?<!\\p{L})(?:U|u|In|in|V):?\\s*)${none("editor")}[\\s,]*`), "$1"],
  [re(`${none("container")}\\s*/\\s*`), ""],
  [re(`//\\s*${none("container")}`), none("container")],
  [re(`${none("place")}:`), none("place")],
  [re(`:\\s*([${none("publisher")}${none("institution")}])`), "$1"],
  [re(`;\\s*${none("volume")}\\s*:`), ":"],
  [re(`${none("year")}\\.(?=,)`), none("year")],
];

/** Of the separators around empty fields the strongest stays, and a space if either had one. */
function joinSeparators(gap: string): string {
  const mark = [".", ";", ":", ","].find((c) => gap.includes(c)) ?? "";
  return mark + (/\s/.test(gap) ? " " : "");
}

function dropEmptyFields(text: string): string {
  let out = text;
  for (const [pattern, to] of RULES) out = out.replace(pattern, to);
  let previous = "";
  while (previous !== out) {
    previous = out;
    out = out
      .replace(re(`[(\\[<]${S}(?:${E}${S})+[)\\]>]`), none("n"))
      .replace(re(`([(\\[<])${S}(?:${E}${S})+`), "$1")
      .replace(re(`${S}(?:${E}${S})+([)\\]>])`), "$1");
  }
  return out
    .replace(re(`^${S}(?:${E}${S})+`, "u"), "")
    .replace(re(`${S}(?:${E}${S})+$`, "u"), (gap) => (gap.includes(".") ? "." : ""))
    .replace(re(`${S}(?:${E}${S})+`), joinSeparators);
}

/** Fill `{fields}`, settle `[[...]]` groups and remove what the empty fields leave behind. */
export function renderSpecTemplate(
  template: string,
  values: Readonly<Record<string, string>>,
): string {
  const has = (key: string) => (values[key] ?? "").trim() !== "";
  const marked = template
    .replace(/\[\[(.*?)\]\]/g, (_m, group: string) =>
      [...group.matchAll(/\{(\w+)\}/g)].some((m) => has(m[1]!)) ? group : "",
    )
    .replace(/\{(\w+)\}/g, (_m, key: string) => (has(key) ? full(key) : none(key)));
  // The fields are still marks here, so only the text of the template is tidied.
  return (
    tidy(dropEmptyFields(marked))
      // A value that ends a sentence gets no full stop on top of it, nor a comma a second one.
      .replace(re(`([${FULL}])([.,]?)`, "g"), (_m, token: string, mark: string) => {
        const value = values[TEMPLATE_KEYS[FULL.indexOf(token)]!]!.trim();
        const doubled = mark === "." ? /[.?!…]$/.test(value) : value.endsWith(mark);
        return value + (mark && doubled ? "" : mark);
      })
  );
}

const KIND_IN_TEXT = new RegExp(words.workKind, "iu");
const DISSERTATION = new RegExp(words.dissertation, "iu");

export function namesWorkKind(template: string): boolean {
  return KIND_IN_TEXT.test(template);
}

/** Replace the kind of thesis the template names; its place and punctuation stay the faculty's. */
export function withWorkKind(text: string, kind: string): string {
  const chosen = kind.trim();
  if (!chosen) return text;
  return text.replace(KIND_IN_TEXT, (match, adjective: string | undefined) => {
    const adj = !adjective
      ? ""
      : DISSERTATION.test(chosen)
        ? words.unpublishedFeminine
        : /a $/u.test(adjective)
          ? words.unpublishedMasculine
          : adjective.toLowerCase();
    const out = adj + chosen;
    return /^\p{Lu}/u.test(match) ? out[0]!.toLocaleUpperCase("hr-HR") + out.slice(1) : out;
  });
}

function tidy(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .replace(/\s+([.,])/g, "$1")
    .replace(/\.{2,}/g, ".")
    .replace(/,{2,}/g, ",")
    .replace(/\(\s*\)/g, "")
    .trim();
}
