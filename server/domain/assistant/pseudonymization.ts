/**
 * Pseudonymization of personal data before a text goes to the AI provider,
 * and its restoration in the answer (AI-PSEUDONIMIZACIJA-SRV, Daniel
 * 18. 12. 2026.; GDPR data minimisation, DPIA).
 *
 * A pseudonymizer belongs to one request: every call of the request shares
 * one table, so the same surface form gets the same placeholder in the
 * paragraph, in the history and in a tool result, and the answer is restored
 * from that table only. Nothing of the table leaves the process.
 *
 * What is masked, in this order, outside placeholders already in the text:
 * - e-mail addresses (`[EMAIL_n]`);
 * - an OIB: eleven digits standing alone whose ISO 7064 MOD 11,10 check digit
 *   holds (`[OIB_n]`);
 * - a JMBAG: ten digits standing alone (`[JMBAG_n]`);
 * - names (`[OSOBA_n]`): the names the server knows for the request (the
 *   student, the mentor, the caller) and the names the text itself labels
 *   (`Mentor:`, `Student:`, `Ime i prezime:` ...) or titles (`prof. dr. sc.`).
 *   A whole name is masked first, in its order and reversed, then each of its
 *   words and each part of a hyphenated word (`Kovač-Horvat` gives `Kovač`
 *   and `Horvat`), in the Croatian case forms of a closed list of endings,
 *   with a fleeting a (`Petar` → `Petra`, `Petrom`). A word counts only when
 *   it starts with a capital letter, so `ana` the word is never a name while
 *   `Ana`, `Ani` and `ANA` are.
 *
 * Each distinct surface form has its own placeholder, so restoration gives
 * back exactly the characters that were masked. A placeholder the answer
 * contains but the table does not (the model made one up, or the text had one
 * already) stays as it is. Numbers taken by such placeholders in the text are
 * never issued, so a literal one is never restored into a person.
 *
 * Pure: no database, network, clock or randomness.
 */

export const PSEUDONYM_KINDS = Object.freeze(["OSOBA", "EMAIL", "OIB", "JMBAG"] as const);
export type PseudonymKind = (typeof PSEUDONYM_KINDS)[number];

/** A placeholder of any kind, as it appears in a text. */
export const PSEUDONYM_PATTERN = /\[(OSOBA|EMAIL|OIB|JMBAG)_([1-9][0-9]{0,5})\]/gu;

/** The most names one request may learn from its texts and from the server. */
export const PSEUDONYM_NAMES_MAX = 64;

/** The most words a name may have. */
export const PSEUDONYM_NAME_WORDS_MAX = 4;

// Starts only where a run of address characters starts, so one long run is
// scanned once, not once per position (a work text is up to 96 KiB).
const EMAIL =
  /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/gu;
const ELEVEN_DIGITS = /(?<![\p{L}\p{N}])[0-9]{11}(?![\p{L}\p{N}])/gu;
const TEN_DIGITS = /(?<![\p{L}\p{N}])[0-9]{10}(?![\p{L}\p{N}])/gu;

/** One word of a name: letters, combining marks, an apostrophe or a hyphen. */
const NAME_WORD = /^[\p{L}\p{M}][\p{L}\p{M}'’-]*$/u;
const CAPITALIZED = /^\p{Lu}/u;
const NOT_LETTER_BEFORE = "(?<![\\p{L}\\p{M}\\p{N}])";
const NOT_LETTER_AFTER = "(?![\\p{L}\\p{M}\\p{N}])";

/** Academic and professional titles, without their dots, in lower case. */
const TITLE_WORDS: ReadonlySet<string> = new Set([
  "art",
  "bacc",
  "dipl",
  "doc",
  "dr",
  "educ",
  "ing",
  "iur",
  "izv",
  "mag",
  "med",
  "mr",
  "oec",
  "phil",
  "pol",
  "pred",
  "prof",
  "red",
  "sc",
  "spec",
  "struc",
  "univ",
  "v",
]);

/** Words of a title page that end a name: the next field, never a name word. */
const FIELD_WORDS: ReadonlySet<string> = new Set([
  "adresa",
  "broj",
  "datum",
  "e-mail",
  "email",
  "godina",
  "jmbag",
  "kolegij",
  "maticni",
  "mail",
  "naslov",
  "oib",
  "smjer",
  "studij",
  "tel",
  "telefon",
]);

/** Labels after which a title page or a signature names a person. */
const NAME_LABEL =
  /(?<![\p{L}\p{M}])(?:ime\s+i\s+prezime|studentica|student|autorica|autor|komentorica|komentor|sumentorica|sumentor|mentorica|mentor|pristupnica|pristupnik|izradila|izradio|nastavnica|nastavnik|voditeljica|voditelj|asistentica|asistent)[ \t]*:(?=([^\n\r]{0,160}))/giu;

/** A title that opens a name: `prof.`, `doc.`, `dr.`, `mr.`, `izv. prof.`, `red. prof.`. */
const NAME_TITLE = /(?<![\p{L}\p{M}])(?:izv|red|prof|doc|dr|mr)\.(?=([^\n\r]{0,160}))/giu;

/**
 * Croatian case endings a name word may take after its stem, longest first.
 * The stem of a word ending in a vowel drops that vowel (Ivana → Ivan-).
 */
const NAME_ENDINGS = Object.freeze([
  "ovom",
  "evom",
  "inom",
  "oga",
  "omu",
  "ome",
  "ama",
  "ima",
  "ovi",
  "ove",
  "ova",
  "ovu",
  "evi",
  "eve",
  "eva",
  "evu",
  "ina",
  "ine",
  "inu",
  "ini",
  "ino",
  "om",
  "em",
  "og",
  "oj",
  "im",
  "ih",
  "ov",
  "ev",
  "in",
  "a",
  "e",
  "i",
  "o",
  "u",
] as const);
const ENDINGS_SOURCE = `(?:${NAME_ENDINGS.join("|")})?`;
const ENDINGS_REQUIRED = `(?:${NAME_ENDINGS.join("|")})`;

/**
 * A word whose last syllable has a fleeting a: `Petar` → `Petr-a`,
 * `Aleksandar` → `Aleksandr-om`, `Marac` → `Marc-a`, `Petak` → `Petk-a`. The
 * short stem counts only with an ending; masking a rarer form too wide is
 * harmless, as it is restored exactly.
 */
const FLEETING_A = /[^aeiou]a[rck]$/iu;

/** The OIB check digit (ISO 7064 MOD 11,10) of eleven digits holds. */
export function isValidOib(value: string): boolean {
  if (!/^[0-9]{11}$/u.test(value)) return false;
  let rest = 10;
  for (let index = 0; index < 10; index += 1) {
    rest = (rest + Number(value[index])) % 10;
    if (rest === 0) rest = 10;
    rest = (rest * 2) % 11;
  }
  const check = (11 - rest) % 10;
  return check === Number(value[10]);
}

/** A word in lower case without diacritics, for the closed lists of plain words. */
function folded(word: string): string {
  return word.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

function bare(word: string): string {
  return folded(word.replace(/\.+$/u, ""));
}

/**
 * The words of one name, without titles, punctuation around the words or
 * words shorter than two letters. A hyphenated word stays whole here; its
 * parts are matched as words of their own (matchersOf).
 */
export function nameWordsOf(name: string): readonly string[] {
  const words: string[] = [];
  for (const raw of name.normalize("NFC").split(/[\s\u00a0]+/u)) {
    const word = raw.replace(/^[^\p{L}\p{M}]+|[^\p{L}\p{M}]+$/gu, "");
    if (word === "" || TITLE_WORDS.has(bare(raw)) || !NAME_WORD.test(word)) continue;
    if ([...word].length < 2) continue;
    words.push(word);
  }
  return words.slice(0, PSEUDONYM_NAME_WORDS_MAX);
}

/**
 * The names of a list of stored values: a value may hold several names
 * separated by commas or semicolons (a mentor field joins them with ", ").
 * Empty, null and repeated names are dropped.
 */
export function personalNamesOf(values: readonly (string | null | undefined)[]): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string") continue;
    for (const part of value.split(/[,;\n]+/u)) {
      const words = nameWordsOf(part);
      if (words.length === 0) continue;
      const name = words.join(" ");
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      names.push(name);
    }
  }
  return names;
}

/**
 * The name that opens a captured line: capitalized words after optional
 * titles, at most four, ending at the first other word or at punctuation.
 */
function leadingName(rest: string): string | null {
  const words: string[] = [];
  for (const raw of rest.split(/[ \t\u00a0]+/u)) {
    if (raw === "") continue;
    if (words.length === 0 && TITLE_WORDS.has(bare(raw.replace(/,$/u, "")))) continue;
    // A word before a colon is the next label, not a name.
    if (raw.endsWith(":")) break;
    const word = raw.replace(/[,;.)!?]+$/u, "");
    if (!NAME_WORD.test(word) || !CAPITALIZED.test(word) || FIELD_WORDS.has(folded(word))) {
      break;
    }
    words.push(word);
    if (word !== raw || words.length === PSEUDONYM_NAME_WORDS_MAX) break;
  }
  const name = nameWordsOf(words.join(" "));
  return name.length === 0 ? null : name.join(" ");
}

/** Names a text itself labels or titles (`Mentor: …`, `prof. dr. sc. …`). */
export function labelledNamesOf(text: string): string[] {
  const names: string[] = [];
  for (const pattern of [NAME_LABEL, NAME_TITLE]) {
    for (const match of text.matchAll(pattern)) {
      const name = leadingName(match[1] ?? "");
      if (name !== null) names.push(name);
    }
  }
  return personalNamesOf(names);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/** One word of a name in its case forms. */
function wordSource(word: string): string {
  const letters = [...word];
  const stem =
    letters.length >= 3 && /[aeiouAEIOU]$/u.test(word) ? letters.slice(0, -1).join("") : word;
  const forms = `${escapeRegExp(stem)}${ENDINGS_SOURCE}`;
  if (letters.length < 4 || !FLEETING_A.test(word)) return forms;
  const short = `${letters.slice(0, -2).join("")}${letters.at(-1) ?? ""}`;
  return `(?:${forms}|${escapeRegExp(short)}${ENDINGS_REQUIRED})`;
}

/** The words of a name and the parts of its hyphenated words, each once. */
function singleWordsOf(words: readonly string[]): string[] {
  const singles = new Set<string>();
  for (const word of words) {
    singles.add(word);
    for (const part of word.split(/[-\u2010\u2011]/u)) {
      if (part !== word && [...part].length >= 2 && NAME_WORD.test(part)) singles.add(part);
    }
  }
  return [...singles];
}

type NameMatcher = { readonly pattern: RegExp; readonly first: string; readonly words: number };

function matchersOf(name: string): NameMatcher[] {
  const words = nameWordsOf(name);
  if (words.length === 0) return [];
  const first = words[0] ?? "";
  const sequence = (list: readonly string[]) =>
    new RegExp(
      `${NOT_LETTER_BEFORE}${list.map(wordSource).join("[\\s\\u00a0]+")}${NOT_LETTER_AFTER}`,
      "giu",
    );
  const matchers: NameMatcher[] = [];
  if (words.length > 1) {
    matchers.push({ pattern: sequence(words), first, words: words.length });
    const reversed = [...words].reverse();
    matchers.push({
      pattern: sequence(reversed),
      first: reversed[0] ?? first,
      words: words.length,
    });
  }
  for (const word of singleWordsOf(words)) {
    matchers.push({ pattern: sequence([word]), first: word, words: 1 });
  }
  return matchers;
}

/** Applies `replace` only to the parts of `text` outside placeholders. */
function outsidePlaceholders(text: string, replace: (part: string) => string): string {
  let out = "";
  let last = 0;
  for (const match of text.matchAll(PSEUDONYM_PATTERN)) {
    const at = match.index;
    out += replace(text.slice(last, at)) + match[0];
    last = at + match[0].length;
  }
  return out + replace(text.slice(last));
}

export type Pseudonymizer = {
  /** The text with every personal datum found replaced by its placeholder. */
  mask(text: string): string;
  /** The text with every placeholder of this pseudonymizer restored. */
  restore(text: string): string;
  /** How many surface forms are masked so far. */
  readonly size: number;
};

/**
 * A pseudonymizer for one request over the names the server knows for it.
 * Names found in masked texts are added to the known ones, up to
 * PSEUDONYM_NAMES_MAX.
 */
export function createPseudonymizer(knownNames: readonly string[]): Pseudonymizer {
  const original = new Map<string, string>();
  const placeholderOf = new Map<string, string>();
  const reserved = new Map<PseudonymKind, Set<number>>(
    PSEUDONYM_KINDS.map((kind) => [kind, new Set<number>()]),
  );
  const next = new Map<PseudonymKind, number>(PSEUDONYM_KINDS.map((kind) => [kind, 1]));
  const names: string[] = [];
  const nameKeys = new Set<string>();
  let matchers: NameMatcher[] = [];

  const learn = (list: readonly string[]) => {
    let changed = false;
    for (const name of personalNamesOf(list)) {
      const key = name.toLowerCase();
      if (nameKeys.has(key) || names.length >= PSEUDONYM_NAMES_MAX) continue;
      nameKeys.add(key);
      names.push(name);
      changed = true;
    }
    if (!changed) return;
    // Whole names before single words, longer first, so a whole name wins
    // over a word of it or of another name.
    matchers = names
      .flatMap(matchersOf)
      .sort((a, b) => b.words - a.words || b.pattern.source.length - a.pattern.source.length);
  };

  const issue = (kind: PseudonymKind, surface: string): string => {
    const known = placeholderOf.get(`${kind}\u0000${surface}`);
    if (known !== undefined) return known;
    const taken = reserved.get(kind) ?? new Set<number>();
    let number = next.get(kind) ?? 1;
    while (taken.has(number)) number += 1;
    next.set(kind, number + 1);
    const placeholder = `[${kind}_${number}]`;
    placeholderOf.set(`${kind}\u0000${surface}`, placeholder);
    original.set(placeholder, surface);
    return placeholder;
  };

  const reserve = (text: string) => {
    for (const match of text.matchAll(PSEUDONYM_PATTERN)) {
      const placeholder = match[0];
      if (original.has(placeholder)) continue;
      reserved.get(match[1] as PseudonymKind)?.add(Number(match[2]));
    }
  };

  learn(knownNames);

  return {
    mask(text) {
      const normalized = text.normalize("NFC");
      reserve(normalized);
      learn(labelledNamesOf(normalized));
      let out = outsidePlaceholders(normalized, (part) =>
        part.replace(EMAIL, (email) => issue("EMAIL", email)),
      );
      out = outsidePlaceholders(out, (part) =>
        part.replace(ELEVEN_DIGITS, (digits) =>
          isValidOib(digits) ? issue("OIB", digits) : digits,
        ),
      );
      out = outsidePlaceholders(out, (part) =>
        part.replace(TEN_DIGITS, (digits) => issue("JMBAG", digits)),
      );
      for (const matcher of matchers) {
        out = outsidePlaceholders(out, (part) =>
          part.replace(matcher.pattern, (found) =>
            CAPITALIZED.test(found) || found.startsWith(matcher.first.charAt(0))
              ? issue("OSOBA", found)
              : found,
          ),
        );
      }
      return out;
    },
    restore(text) {
      return text.replace(
        PSEUDONYM_PATTERN,
        (placeholder) => original.get(placeholder) ?? placeholder,
      );
    },
    get size() {
      return original.size;
    },
  };
}
