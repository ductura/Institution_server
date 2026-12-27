// The similarity check on the dev fake server (work.similarity.get, .post and
// work.similarity-source.get, PODUDARNOST-SRV, D-260). The report is one
// invented report over an invented text, the same for every work, so the page
// can be built and shown without the service. The rules of who reads what are
// the real ones: the owner at any time, a teacher only a submitted work. A
// check runs for one reading and is then done. All people, titles and addresses
// are invented.
import { isDeepStrictEqual } from "node:util";

import type { Operations } from "../../contracts/index.ts";
import { taughtAssignment } from "./assignment-milestones-routes.ts";
import type { Handlers } from "./server.ts";
import { type Account, readerOf, type State } from "./state.ts";

type Kind = "uncited" | "cited-without-quotes" | "correctly-cited";
type Passage = {
  readonly source: string;
  readonly category: Kind;
  /** The passage in the work; |…| marks words that differ from the source. */
  readonly text: string;
  readonly original: string;
  readonly before: string;
  readonly after: string;
};

const SOURCES = [
  {
    id: "1f43cecceb48b245",
    title: "Javni prijevoz i navike građana u srednje velikim gradovima",
    author: "Horvatić, Lada; Perković, Niko",
    year: 2021,
    url: "https://casopis.example.invalid/promet-1",
  },
  {
    id: "711fd6d9781015cb",
    title: "Zašto građani čekaju autobus",
    author: "vijesti.example.invalid",
    year: null,
    url: "https://vijesti.example.invalid/autobus",
  },
  {
    id: "d372e68e49dccc70",
    title: "Gradska mobilnost: pregled europskih iskustava",
    author: "Barišić, Tena",
    year: 2019,
    url: "https://repozitorij.example.invalid/mobilnost.pdf",
  },
] as const;

const PASSAGES: readonly Passage[] = [
  {
    source: "1f43cecceb48b245",
    category: "uncited",
    text: "Građani srednje velikih gradova sve rjeđe koriste autobus za svakodnevne odlaske na posao, a najčešći razlog koji navode jest nepouzdan vozni red",
    original:
      "Građani srednje velikih gradova sve rjeđe koriste autobus za svakodnevne odlaske na posao, a najčešći razlog koji navode jest nepouzdan vozni red",
    before: "Anketa je provedena u četiri grada. ",
    after: ". Cijena karte pritom ima manju ulogu.",
  },
  {
    source: "711fd6d9781015cb",
    category: "cited-without-quotes",
    text: "Ispitanici su spremni platiti |višu cijenu| ako znaju da će stići na vrijeme",
    original: "Ispitanici su spremni platiti |skuplju kartu| ako znaju da će stići na vrijeme",
    before: "",
    after: ", pokazalo je istraživanje.",
  },
  {
    source: "d372e68e49dccc70",
    category: "correctly-cited",
    text: "Zasebna traka za autobuse najjeftiniji je način da se skrati vrijeme putovanja u gradskom središtu",
    original:
      "Zasebna traka za autobuse najjeftiniji je način da se skrati vrijeme putovanja u gradskom središtu",
    before: "Iskustva sedam gradova slažu se u jednome. ",
    after: ".",
  },
];

const [FIRST, SECOND, THIRD] = PASSAGES.map(({ text }) => text.replaceAll("|", ""));
const REFERENCES = [
  "Barišić, T. (2019). Gradska mobilnost: pregled europskih iskustava.",
  "Kovačević, M. (2015). Navike putnika u javnom prijevozu srednje velikih gradova.",
  "Perković, S. (2008). Grad i promet. Zagreb: Naklada Lipa.",
] as const;
const BIBLIOGRAPHY = `Literatura\n${REFERENCES.join("\n")}`;
const TEXT = `Uvod\nOvaj rad bavi se razlozima zbog kojih stanovnici biraju automobil umjesto javnog prijevoza.\n${FIRST}. U nastavku se taj nalaz uspoređuje s vlastitim opažanjima s triju stajališta.\n${SECOND} (Vijesti, 2023). Slično su odgovarali i putnici s kojima sam razgovarala.\nRasprava\n„${THIRD}” (Barišić, 2019, str. 4). Taj se zaključak može provjeriti i na primjeru iz ovog rada.\n${BIBLIOGRAPHY}`;

const entry = (text: string) => ({
  start: TEXT.indexOf(text),
  end: TEXT.indexOf(text) + text.length,
});
const wordsOf = (text: string) => text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0;

/** The parts outside |…| as ranges of the text without the marks. */
function sameRanges(marked: string, from: number): { start: number; end: number }[] {
  let at = from;
  return marked.split("|").flatMap((part, index) => {
    const start = at;
    at += part.length;
    const text = part.trim();
    if (index % 2 === 1 || text === "") return [];
    const first = start + part.indexOf(text);
    return [{ start: first, end: first + text.length }];
  });
}

const sameWords = (marked: string) =>
  wordsOf(
    marked
      .split("|")
      .filter((_, index) => index % 2 === 0)
      .join(" "),
  );

const MATCHES = PASSAGES.map((passage, index) => {
  const plain = passage.text.replaceAll("|", "");
  const start = TEXT.indexOf(plain);
  const pdf = passage.source === "d372e68e49dccc70";
  return {
    sourceId: passage.source,
    category: passage.category,
    start,
    end: start + plain.length,
    same: sameRanges(passage.text, start),
    words: sameWords(passage.text),
    source: {
      before: passage.before,
      text: passage.original.replaceAll("|", ""),
      after: passage.after,
      same: sameRanges(passage.original, 0),
      page: pdf ? 4 : null,
    },
    copy: { part: pdf ? "pdf" : "page", fragment: pdf ? "page=4" : `ductura-n${index}` },
  };
});

function report(now: Date) {
  // A correctly cited passage is shown and is not part of the share.
  const counted = MATCHES.filter(({ category }) => category !== "correctly-cited");
  const matchedWords = counted.reduce((sum, { words }) => sum + words, 0);
  const countedWords = wordsOf(TEXT) - wordsOf(BIBLIOGRAPHY);
  return {
    text: TEXT,
    percent: Math.round((1000 * matchedWords) / countedWords) / 10,
    matchedWords,
    countedWords,
    checkedAt: now.toISOString(),
    sources: SOURCES.map((source) => ({
      ...source,
      words: counted
        .filter(({ sourceId }) => sourceId === source.id)
        .reduce((sum, { words }) => sum + words, 0),
      readAt: now.toISOString(),
    })),
    matches: MATCHES,
    notCompared: [
      { kind: "bibliography", start: TEXT.indexOf(BIBLIOGRAPHY), end: TEXT.length } as const,
    ],
    internet: { running: false, passages: 9, notSearched: 2, pages: 31, wholeWeb: true },
    // The third is a book: it is not in the list, and the report only counts it.
    references: {
      entries: REFERENCES.length,
      foreign: "done",
      found: [
        {
          ...entry(REFERENCES[0]),
          title: "Gradska mobilnost: pregled europskih iskustava",
          author: "Barišić, Tena",
          year: 2019,
          url: "https://hrcak.example.invalid/mobilnost",
          otherYear: false,
          retraction: null,
        },
        {
          ...entry(REFERENCES[1]),
          title: "Navike putnika u javnom prijevozu srednje velikih gradova",
          author: "Kovačević, Marta",
          year: 2018,
          url: "https://dabar.example.invalid/navike-putnika",
          otherYear: true,
          retraction: {
            kind: "retracted",
            date: "2020-02-06",
            url: "https://doi.example.invalid/obavijest",
          },
        },
      ],
    },
  };
}

type Settings = NonNullable<
  Operations["teacher.assignment-similarity.get"]["success"]["body"]["settings"]
>;
// Keyed by the assignments array, as the milestones: a reset of the state replaces it.
const SETTINGS = new WeakMap<object, Map<string, Settings>>();
function settingsOf(state: State): Map<string, Settings> {
  const all = SETTINGS.get(state.assignments) ?? new Map<string, Settings>();
  SETTINGS.set(state.assignments, all);
  return all;
}

type Check = { runs: boolean; checkedAt: Date | null };
const CHECKS = new WeakMap<object, Map<string, Check>>();

/** The work and the key of its check: one before submission, one per submitted version. */
function accessOf(state: State, account: Account, documentId: string | undefined) {
  const work = state.works.find((candidate) => candidate.documentId === documentId);
  const reader = readerOf(state, work, account);
  if (work === undefined || reader === null || (reader === "owner" && work.revision < 1)) {
    return "not_found" as const;
  }
  const submitted = work.state === "submitted";
  if (reader === "teacher" && !submitted) return "not_submitted" as const;
  const checks = CHECKS.get(state) ?? new Map<string, Check>();
  CHECKS.set(state, checks);
  const key = `${work.documentId}#${submitted ? work.revision : "draft"}`;
  const settings = settingsOf(state).get(work.assignmentId) ?? null;
  return { version: { revision: Math.max(1, work.revision), submitted, settings }, checks, key };
}

const PAGE = (id: string) => {
  const source = SOURCES.find((candidate) => candidate.id === id);
  const passages = MATCHES.filter(({ sourceId }) => sourceId === id).map(
    ({ source: { before, text, after }, copy }) =>
      `<p>${before}<mark id="${copy.fragment}" style="background:#c62828;color:#fff">${text}</mark>${after}</p>`,
  );
  return `<!doctype html><html lang="hr"><meta charset="utf-8"><title>${source?.title}</title><h1>${source?.title}</h1>${passages.join("")}</html>`;
};

/** The n-th exclusion of a work, deterministic so a scenario can name it. */
export function similarityExclusionIdOf(n: number): string {
  return `000000f1-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
}

type Actor = { name: string; role: "teacher" };
type Exclusion = {
  exclusionId: string;
  source: { id: string; title: string; url: string | null };
  reason: string;
  text: string;
  excludedBy: Actor;
  excludedAt: string;
  restoration: { text: string; restoredBy: Actor; restoredAt: string } | null;
};
const EXCLUSIONS = new WeakMap<object, Map<string, Exclusion[]>>();

function exclusionsOf(state: object, documentId: string): Exclusion[] {
  const works = EXCLUSIONS.get(state) ?? new Map<string, Exclusion[]>();
  EXCLUSIONS.set(state, works);
  const list = works.get(documentId) ?? [];
  works.set(documentId, list);
  return list;
}

/** No two passages of the invented report share a word, so each source takes only its own away. */
function shareOf(
  { matchedWords, countedWords, sources }: ReturnType<typeof report>,
  list: Exclusion[],
) {
  const out = new Set(list.filter((e) => e.restoration === null).map(({ source }) => source.id));
  const left =
    matchedWords -
    sources.filter(({ id }) => out.has(id)).reduce((sum, { words }) => sum + words, 0);
  return { percent: Math.round((1000 * left) / countedWords) / 10, matchedWords: left };
}

const actorOf = (account: Account): Actor => ({
  name: `${account.givenName} ${account.familyName}`,
  role: "teacher",
});

/** The exclusions of a submitted work whose teacher asks; null is 404. */
function writable(state: State, account: Account, documentId: string | undefined) {
  const work = state.works.find((candidate) => candidate.documentId === documentId);
  const access = accessOf(state, account, documentId);
  if (typeof access === "string" || readerOf(state, work, account) !== "teacher") return null;
  return { list: exclusionsOf(state, work!.documentId), check: access.checks.get(access.key) };
}

export const SIMILARITY_HANDLERS: Handlers = {
  "teacher.assignment-similarity.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const found = taughtAssignment(state, account, params.assignmentId);
    if (found === null) return { error: "not_found" };
    return {
      status: 200,
      body: { enabled: true, settings: settingsOf(state).get(found.id) ?? null },
    };
  },
  "teacher.assignment-similarity.put": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const found = taughtAssignment(state, account, params.assignmentId);
    if (found === null) return { error: "not_found" };
    const all = settingsOf(state);
    const { own, ...settings } = body;
    if (new Set(settings.categories).size !== settings.categories.length) {
      return { error: "invalid_input" };
    }
    if (!own) all.delete(found.id);
    else {
      const before = all.get(found.id);
      const next = structuredClone(settings);
      next.categories.sort();
      // The same settings again keep their time.
      const setAt = before?.setAt ?? "";
      const same = isDeepStrictEqual(before, { ...next, setAt });
      if (!same) all.set(found.id, { ...next, setAt: now.toISOString() });
    }
    return { status: 200, body: { enabled: true, settings: all.get(found.id) ?? null } };
  },
  "work.similarity-exclusions.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const { sourceId, reason, text } = body as { sourceId: string; reason: string; text: string };
    const found = writable(state, account, params.documentId);
    const source = SOURCES.find(({ id }) => id === sourceId);
    if (found?.check?.runs !== false || source === undefined) return { error: "not_found" };
    if (found.list.some((e) => e.restoration === null && e.source.id === sourceId)) {
      return { error: "conflict" };
    }
    const exclusion: Exclusion = {
      exclusionId: similarityExclusionIdOf(found.list.length + 1),
      source: { id: source.id, title: source.title, url: source.url },
      reason,
      text,
      excludedBy: actorOf(account),
      excludedAt: now.toISOString(),
      restoration: null,
    };
    found.list.push(exclusion);
    return { status: 201, body: structuredClone(exclusion) } as never;
  },
  "work.similarity-exclusion-restore.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(params.exclusionId ?? "")) {
      return { error: "invalid_input" };
    }
    const exclusion = writable(state, account, params.documentId)?.list.find(
      (e) => e.exclusionId === params.exclusionId,
    );
    if (exclusion === undefined) return { error: "not_found" };
    if (exclusion.restoration !== null) return { error: "conflict" };
    exclusion.restoration = {
      text: (body as { text: string }).text,
      restoredBy: actorOf(account),
      restoredAt: now.toISOString(),
    };
    return { status: 200, body: structuredClone(exclusion) } as never;
  },
  "work.similarity.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const access = accessOf(state, account, params.documentId);
    if (access === "not_found") return { error: "not_found" };
    if (access === "not_submitted") return { status: 200, body: { state: "not_submitted" } };
    const check = access.checks.get(access.key);
    if (check === undefined) return { status: 200, body: { state: "none", ...access.version } };
    if (check.runs) {
      check.runs = false;
      return { status: 200, body: { state: "running", ...access.version } };
    }
    const done = report(check.checkedAt ?? new Date(0));
    const exclusions = structuredClone(exclusionsOf(state, params.documentId!));
    const share = shareOf(done, exclusions);
    return {
      status: 200,
      body: { state: "done", ...access.version, report: done, exclusions, share },
    } as never;
  },
  "work.similarity.post": ({ state, account, params, now }) => {
    if (account === null) return { error: "unauthorized" };
    const access = accessOf(state, account, params.documentId);
    if (typeof access === "string") return { error: "not_found" };
    if (!access.checks.has(access.key)) {
      access.checks.set(access.key, { runs: true, checkedAt: now });
    }
    return { status: 202 };
  },
  "work.similarity-source.get": ({ state, account, params, query }) => {
    if (account === null) return { error: "unauthorized" };
    const access = accessOf(state, account, params.documentId);
    if (typeof access === "string" || access.checks.get(access.key)?.runs !== false) {
      return { error: "not_found" };
    }
    const part = query.part ?? "page";
    const id = params.sourceId ?? "";
    if (!MATCHES.some(({ sourceId, copy }) => sourceId === id && copy.part === part)) {
      return { error: "not_found" };
    }
    return part === "pdf"
      ? {
          status: 200,
          body: new Blob(["%PDF-1.4\n% izmisljeno\n%%EOF\n"], { type: "application/pdf" }),
        }
      : { status: 200, body: new Blob([PAGE(id)], { type: "text/html" }) };
  },
};
