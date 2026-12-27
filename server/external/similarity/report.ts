// The answer of the similarity service in our words. The service is another
// program, so every field is read as unknown; an answer that is not as agreed
// throws, and the route checks the result against its contract once more.

type Json = Readonly<Record<string, unknown>>;
type Span = { readonly start: number; readonly end: number };

export type SimilarityAnswer =
  | { readonly state: "none" | "running" | "failed" | "outdated" }
  | { readonly state: "unreadable"; readonly reason: "too_little_text" | "not_readable" }
  | { readonly state: "done"; readonly report: Json };

const TITLE_MAX = 2000;
const URL_MAX = 4096;
const CONTEXT_MAX = 2000;
const NOT_COMPARED: Readonly<Record<string, string>> = {
  literatura: "bibliography",
  biljeska: "footnote",
  predlozak: "template",
};

class Malformed extends Error {
  constructor(field: string) {
    super(`similarity: unexpected ${field}`);
    this.name = "Malformed";
  }
}

function object(value: unknown, field: string): Json {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Malformed(field);
  }
  return value as Json;
}

function list(value: unknown, field: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new Malformed(field);
  return value;
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string") throw new Malformed(field);
  return value;
}

/** null and a missing field are the same to the service. */
function textOrNull(value: unknown, field: string, max: number): string | null {
  return value === null || value === undefined || value === ""
    ? null
    : text(value, field).slice(0, max);
}

function count(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Malformed(field);
  return value;
}

/** The word of the contract for a word of the service; a word that is not agreed is refused. */
function named<T extends string>(
  words: Readonly<Record<string, T>>,
  value: unknown,
  field: string,
): T {
  const word = Object.entries(words).find(([key]) => key === value)?.[1];
  if (word === undefined) throw new Malformed(field);
  return word;
}

const spans = (value: unknown, field: string): Span[] =>
  list(value, field).map((pair) => {
    const [start, end] = list(pair, field);
    return { start: count(start, field), end: count(end, field) };
  });

/** An address is a link in the report, so only http and https pass. */
function address(value: unknown): string | null {
  if (typeof value !== "string" || value.length > URL_MAX) return null;
  return /^https?:\/\//u.test(value) && URL.canParse(value) ? value : null;
}

function copyOf(match: Json): Json | null {
  const anchor = match.sidroIzvora;
  if (typeof anchor === "string") {
    return { part: anchor.startsWith("page=") ? "pdf" : "page", fragment: anchor };
  }
  const page = match.stranicaIzvora;
  return typeof page === "number" ? { part: "pdf", fragment: `page=${page}` } : null;
}

function matchOf(value: unknown): Json {
  const match = object(value, "match");
  const passage = textOrNull(match.odlomakIzvora, "match.odlomakIzvora", Infinity);
  const around = object(match.okoIzvora ?? {}, "match.okoIzvora");
  return {
    sourceId: text(match.izvorId, "match.izvorId"),
    category: text(match.kategorija, "match.kategorija"),
    start: count(match.pocetak, "match.pocetak"),
    end: count(match.kraj, "match.kraj"),
    same: spans(match.jednako, "match.jednako"),
    words: count(match.rijeci, "match.rijeci"),
    source:
      passage === null
        ? null
        : {
            before:
              textOrNull(around.prije, "match.okoIzvora", Infinity)?.slice(-CONTEXT_MAX) ?? "",
            text: passage,
            after: textOrNull(around.poslije, "match.okoIzvora", CONTEXT_MAX) ?? "",
            same: spans(match.jednakoIzvora, "match.jednakoIzvora"),
            page: typeof match.stranicaIzvora === "number" ? match.stranicaIzvora : null,
          },
    copy: copyOf(match),
  };
}

function sourceOf(value: unknown): Json {
  const source = object(value, "source");
  const read = source.web === undefined || source.web === null ? null : object(source.web, "web");
  return {
    id: text(source.id, "source.id"),
    title: text(source.naslov, "source.naslov").slice(0, TITLE_MAX),
    author: textOrNull(source.autori, "source.autori", TITLE_MAX),
    year: typeof source.godina === "number" ? source.godina : null,
    url: address(source.poveznica),
    words: count(source.rijeci, "source.rijeci"),
    readAt: read === null ? null : text(read.procitano, "web.procitano"),
  };
}

const RETRACTIONS = {
  povucen: "retracted",
  djelomicno: "partial",
  upozorenje: "concern",
} as const;
const FOREIGN = { traje: "running", gotovo: "done", nepotpuno: "partial" } as const;

/** An unknown kind is refused: a notice must not disappear without a word. */
function retractionOf(value: unknown): Json | null {
  if (value === null || value === undefined) return null;
  const { vrsta, datum, url } = object(value, "literatura.povlacenje");
  return {
    kind: named(RETRACTIONS, vrsta, "literatura.povlacenje.vrsta"),
    date: typeof datum === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(datum) ? datum : null,
    url: address(url),
  };
}

/** Null when the service has no list of works; an address that is not of the web leaves its work out. */
function referencesOf(value: unknown): Json | null {
  if (value === null || value === undefined) return null;
  const references = object(value, "literatura");
  return {
    entries: count(references.stavki, "literatura.stavki"),
    foreign:
      references.strani === undefined
        ? "off"
        : named(FOREIGN, references.strani, "literatura.strani"),
    found: list(references.nadeno, "literatura.nadeno").flatMap((item) => {
      const work = object(item, "literatura.nadeno");
      const url = address(work.url);
      const title = text(work.naslov, "literatura.naslov").slice(0, TITLE_MAX);
      if (url === null || title === "") return [];
      return [
        {
          start: count(work.pocetak, "literatura.pocetak"),
          end: count(work.kraj, "literatura.kraj"),
          title,
          author: textOrNull(work.autori, "literatura.autori", TITLE_MAX),
          year: typeof work.godina === "number" ? work.godina : null,
          url,
          otherYear: work.drugaGodina === true,
          retraction: retractionOf(work.povlacenje),
        },
      ];
    }),
  };
}

function reportOf(answer: Json, report: Json): Json {
  const web = answer.web === null || answer.web === undefined ? null : object(answer.web, "web");
  return {
    text: text(answer.tekst, "tekst"),
    percent: count(report.postotak, "postotak"),
    matchedWords: count(report.podudarneRijeci, "podudarneRijeci"),
    countedWords: count(report.brojeneRijeci, "brojeneRijeci"),
    checkedAt: text(answer.zavrseno, "zavrseno"),
    sources: list(answer.izvori, "izvori")
      .filter((source) => object(source, "source").iskljucen !== true)
      .map(sourceOf),
    matches: list(report.podudaranja, "podudaranja").map(matchOf),
    notCompared: list(object(report.izuzeto, "izuzeto").mjesta, "izuzeto").map((value) => {
      const place = object(value, "izuzeto");
      return {
        kind: NOT_COMPARED[text(place.vrsta, "izuzeto.vrsta")],
        start: count(place.pocetak, "izuzeto.pocetak"),
        end: count(place.kraj, "izuzeto.kraj"),
      };
    }),
    internet:
      web === null
        ? null
        : {
            running: web.traje === true,
            passages: count(web.odlomaka, "web.odlomaka"),
            notSearched: count(web.nepretrazeno, "web.nepretrazeno"),
            pages: count(web.stranica, "web.stranica"),
            wholeWeb: web.cijeliWeb === true,
          },
    references: referencesOf(answer.literatura),
  };
}

function hasFirstResult(answer: Json): boolean {
  if (answer.izvjestaj === null || answer.izvjestaj === undefined || !answer.web) return false;
  return object(answer.web, "web").traje === true;
}

export function similarityAnswerOf(value: unknown): SimilarityAnswer {
  const answer = object(value, "answer");
  switch (answer.stanje) {
    case "nema":
      return { state: "none" };
    case "u-redu":
    case "u-obradi":
      // The first result is there while the internet is still searched.
      if (hasFirstResult(answer)) break;
      return { state: "running" };
    case "nije-uspjelo":
      return { state: "failed" };
    case "gotovo":
      break;
    default:
      throw new Malformed("stanje");
  }
  if (answer.promijenjen === true) return { state: "outdated" };
  const report = answer.izvjestaj === null ? null : object(answer.izvjestaj, "izvjestaj");
  // A text too short to compare has no share, so it is never shown as 0 %.
  if (report === null) {
    const empty = answer.razlogNecitanja === "bez-teksta";
    return { state: "unreadable", reason: empty ? "too_little_text" : "not_readable" };
  }
  if (report.postotak === null) return { state: "unreadable", reason: "too_little_text" };
  return { state: "done", report: reportOf(answer, report) };
}
