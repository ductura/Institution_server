import {
  isoDate,
  MONTH_NAME_PATTERN,
  monthFromName,
  normalizeText,
  parseNamedRange,
} from "./croatian-dates.ts";
import { academicWindow } from "./checks.ts";
import { htmlToText } from "./html-text.ts";
import type { CheckFinding, Extraction, RegistrationNote, Term } from "./types.ts";
import { describeUnread, findUnread, flatten, RESTRICTION_WORDS } from "./unread-rest.ts";

const SEASON_ID = new Map([
  ["ZIMSKI", "winter"],
  ["LJETNI", "summer"],
  ["JESENSKI", "autumn"],
]);
const SEASON_NAME = new Map([
  ["ZIMSKI", "Zimski"],
  ["LJETNI", "Ljetni"],
  ["JESENSKI", "Jesenski"],
]);
const SEMESTER_PLURAL = new Map([
  ["zimskog", "zimskih"],
  ["ljetnog", "ljetnih"],
]);
const WRITTEN_SCOPE = "Razdoblje pisanog dijela, ne datum pojedinog kolegija.";
const PERIOD_SCOPE = "Dva termina; cijelo razdoblje iz akademskog kalendara.";

export type FpzInput = {
  pageHtml: string;
  pageUrl: string;
  calendarText: string;
  calendarUrl: string;
};

type Section = { year: number; start: number; text: string };

/** Month headings of the calendar (`LISTOPAD 2026.`, `KOLOVOZ/RUJAN 2026.`) with the year they carry. */
function splitMonthSections(text: string): Section[] {
  const heading = /^[A-ZČĆŠŽĐ]+(?:\/[A-ZČĆŠŽĐ]+)? (\d{4})\.$/gm;
  const found = [...text.matchAll(heading)];
  return found.map((match, index) => ({
    year: Number(match[1]),
    start: match.index ?? 0,
    text: text.slice((match.index ?? 0) + match[0].length, found[index + 1]?.index ?? text.length),
  }));
}

const MONTH_HEADING = [
  "SIJEČANJ",
  "VELJAČA",
  "OŽUJAK",
  "TRAVANJ",
  "SVIBANJ",
  "LIPANJ",
  "SRPANJ",
  "KOLOVOZ",
  "RUJAN",
  "LISTOPAD",
  "STUDENI",
  "PROSINAC",
];

/** Months (1-12) named in a section heading, null when a word is not a month. */
function monthsOfHeading(text: string, section: Section): number[] | null {
  const heading = /^(\S+) \d{4}\.$/m.exec(text.slice(section.start))?.[1] ?? "";
  const months = heading.split("/").map((word) => MONTH_HEADING.indexOf(word) + 1);
  return months.every((month) => month > 0) ? months : null;
}

const MONTH_ABBR = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];

const PERIOD =
  /(\d{1,2})\.(?:(\d{1,2})\.)?–(\d{1,2})\.(\d{1,2})\. (ZIMSKI|LJETNI|JESENSKI) ISPITNI ROK \(DVA TERMINA\)(?::? (\d{1,2})\.(?:(\d{1,2})\.)?–(\d{1,2})\.(\d{1,2})\. prvi termin i (\d{1,2})\.(?:(\d{1,2})\.)?–(\d{1,2})\.(\d{1,2})\. drugi termin(?: pisanog dijela ispita)?)?/g;
/** Repeated second written window of a period (`2.–8.9. JESENSKI ISPITNI ROK (drugi termin)`). */
const SECOND_WINDOW =
  /(\d{1,2})\.(?:(\d{1,2})\.)?–(\d{1,2})\.(\d{1,2})\. (ZIMSKI|LJETNI|JESENSKI) ISPITNI ROK \(drugi termin\)/g;
/** The colour legend closing the calendar: words only, no dates. */
const LEGEND = /Legenda:(?: [A-ZČĆŠŽĐ]+)+$/;
/**
 * Exam vocabulary in calendar text that no rule above consumed. Holidays, teaching
 * weeks and the start of classes carry dates too but none of these words, so what
 * remains with one of them is exam data in an unknown shape and goes to a person.
 */
const EXAM_WORDS = /ispit|termin|\brok|pisan/i;
// `(drugi termin)` is the second line of a period that is already read from its first line.
const PERIOD_HEADING = /(?:ZIMSKI|LJETNI|JESENSKI) ISPITNI ROK(?! \(drugi termin\))/g;
const EXTRA_HEADING = /IZVANREDNI ISPITNI ROK/g;
const PERIOD_HEADING_TEST = /(?:ZIMSKI|LJETNI|JESENSKI) ISPITNI ROK/;
const EXTRA_HEADING_TEST = /IZVANREDNI ISPITNI ROK/;
/** The year heading of the calendar. */
const YEAR_HEADING = /ZA AKADEMSKU GODINU (\d{4})\.\/(\d{4})\./g;
/** The start of classes, read word for word (see `fromCalendar`). */
const START =
  /Početak nastave u zimskom semestru za prijediplomske i diplomske studije: (\d{1,2})\. (\d{1,2})\. (\d{4})\./;
/**
 * How a calendar line that starts a new item begins: a day, a month heading or the
 * legend. Any other line right under a recognised entry continues that entry (a PDF
 * wraps long lines), so it is text the rule did not read.
 */
const ITEM_START = /^(?:\d{1,2}\.|[A-ZČĆŠŽĐ]+(?:\/[A-ZČĆŠŽĐ]+)? \d{4}\.$|Legenda:)/;
/** The only period the calendar may list before the academic year: the previous autumn. */
const PREVIOUS_AUTUMN = "fpz-autumn";
const EXTRA =
  /(\d{1,2})\.(\d{1,2})\. IZVANREDNI ISPITNI ROK \((\d{1,2}):(\d{2}) - (\d{1,2}):(\d{2}) sati\)/g;

/** Announcement file of an extraordinary period on the exam page, with its date stamp. */
const EXTRA_FILE = /Izvanredni ispitni rok[^_]{0,160}_(\d+)\.pdf/gi;
/** Exam and registration words that only the page rules may consume (`Ispitni rokovi` is a title). */
const PAGE_WORDS = /pisan|termin|prijavlj|prijavit|odjav|ispitn\S* rok\b|predrok/i;
/** Quoted source text in a problem is cut, so a report stays readable. */
const quote = (text: string) => {
  const trimmed = text.trim();
  return trimmed.length > 160 ? `…${trimmed.slice(-159)}` : trimmed;
};

function fromCalendar(
  input: FpzInput,
  terms: Term[],
  problems: string[],
): { academicYear: string; start: string | null } {
  const flat = flatten(input.calendarText);
  const text = flat.text;
  const years = [...new Set([...text.matchAll(YEAR_HEADING)].map((y) => `${y[1]}/${y[2]}`))];
  if (years.length > 1) {
    problems.push(`FPZ PDF: kalendar navodi više akademskih godina (${years.join(", ")})`);
  }
  const academicYear = years.length === 1 ? (years[0] ?? "") : "";
  // Read word for word: a start that applies only to some programmes must not become
  // the start of the whole year.
  const startMatch = START.exec(text);
  const startMentions = (text.match(/Početak nastave u zimskom semestru/gi) ?? []).length;
  if (startMentions > 1) {
    problems.push(`FPZ PDF: početak nastave u zimskom semestru naveden ${startMentions} puta`);
  }
  const start = startMatch
    ? isoDate(Number(startMatch[3]), Number(startMatch[2]), Number(startMatch[1]))
    : null;

  // A rule reads its entry only as a whole: anything else on the entry's lines (before or
  // after it) and a line under it that does not start a new item go to a person, as does
  // a restriction anywhere in the calendar.
  for (const unread of findUnread(flat, [YEAR_HEADING, START, PERIOD, SECOND_WINDOW, EXTRA], {
    nextLineStarts: ITEM_START,
    restriction: RESTRICTION_WORDS,
  })) {
    problems.push(describeUnread("FPZ PDF", unread));
  }

  const sections = splitMonthSections(input.calendarText);
  // Text before the first month heading has no year: a period named there cannot be dated.
  const preface = normalizeText(
    input.calendarText
      .slice(0, sections[0]?.start ?? input.calendarText.length)
      .replace(/\n/g, " "),
  );
  const prefaceRest = preface.replace(/ZA AKADEMSKU GODINU \d{4}\.\/\d{4}\./g, " ");
  if (
    PERIOD_HEADING_TEST.test(preface) ||
    EXTRA_HEADING_TEST.test(preface) ||
    EXAM_WORDS.test(prefaceRest)
  ) {
    problems.push("FPZ PDF: ispitni rok naveden izvan mjesečnih odjeljaka kalendara");
  }
  for (const section of sections) {
    const body = normalizeText(section.text.replace(/\n/g, " "));
    const months = monthsOfHeading(input.calendarText, section);
    if (months === null) {
      problems.push(`FPZ PDF: naslov mjesečnog odjeljka nije prepoznat (${section.year}.)`);
    }
    // A date is dated by the section it is in, so it must start in that section's month.
    const inSection = (startMonth: number, what: string) => {
      if (months !== null && !months.includes(startMonth)) {
        problems.push(`FPZ PDF: „${what}” ne počinje u mjesecu odjeljka (${section.year}.)`);
      }
    };
    for (const m of body.matchAll(PERIOD)) {
      const season = m[5] ?? "";
      const endMonth = Number(m[4]);
      const startMonth = m[2] !== undefined ? Number(m[2]) : endMonth;
      const startsOn = isoDate(section.year, startMonth, Number(m[1]));
      const endsOn = isoDate(section.year, endMonth, Number(m[3]));
      if (startsOn === null || endsOn === null) {
        problems.push(`FPZ PDF: nevaljan datum u „${m[0]}”`);
        continue;
      }
      inSection(startMonth, m[0]);
      if (
        m[6] === undefined &&
        body
          .slice((m.index ?? 0) + m[0].length)
          .trimStart()
          .startsWith(":")
      ) {
        // A colon announces written windows; ones the rule cannot read must not vanish.
        problems.push(`FPZ PDF: pisani termini uz „${m[0]}” nisu prepoznati`);
      }
      const id = `fpz-${SEASON_ID.get(season)}`;
      terms.push({
        faculty: "fpz",
        id,
        name: `${SEASON_NAME.get(season)} ispitni rok`,
        startsOn,
        endsOn,
        kind: "regular",
        granularity: "period",
        sourceUrl: input.calendarUrl,
        scopeNote: PERIOD_SCOPE,
      });
      if (m[6] === undefined) continue;
      const w1End = Number(m[9]);
      const w2End = Number(m[13]);
      const windows = [
        [
          isoDate(section.year, m[7] !== undefined ? Number(m[7]) : w1End, Number(m[6])),
          isoDate(section.year, w1End, Number(m[8])),
        ],
        [
          isoDate(section.year, m[11] !== undefined ? Number(m[11]) : w2End, Number(m[10])),
          isoDate(section.year, w2End, Number(m[12])),
        ],
      ] as const;
      windows.forEach(([a, b], index) => {
        if (a === null || b === null) {
          problems.push(`FPZ PDF: nevaljan pisani termin u „${m[0]}”`);
          return;
        }
        terms.push({
          faculty: "fpz",
          id: `${id}-written-${index + 1}`,
          name: `${SEASON_NAME.get(season)} ispitni rok – pisani dio, ${index + 1}. termin`,
          startsOn: a,
          endsOn: b,
          kind: "regular",
          granularity: "written_window",
          parentId: id,
          sourceUrl: input.calendarUrl,
          scopeNote: WRITTEN_SCOPE,
        });
      });
    }
    // Every period named in the calendar must be understood; a line in an unknown shape
    // would otherwise silently disappear from an accepted calendar.
    const recognised = [...body.matchAll(PERIOD)].length;
    const named = [...body.matchAll(PERIOD_HEADING)].length;
    if (named !== recognised) {
      problems.push(
        `FPZ PDF: ${named - recognised} ispitnih razdoblja nije prepoznato (${section.year}.)`,
      );
    }
    const extraNamed = [...body.matchAll(EXTRA_HEADING)].length;
    const extraRecognised = [...body.matchAll(EXTRA)].length;
    if (extraNamed !== extraRecognised) {
      problems.push(
        `FPZ PDF: ${extraNamed - extraRecognised} izvanrednih rokova nije prepoznato (${section.year}.)`,
      );
    }
    for (const m of body.matchAll(SECOND_WINDOW)) {
      const endMonth = Number(m[4]);
      const startMonth = m[2] !== undefined ? Number(m[2]) : endMonth;
      inSection(startMonth, m[0]);
      const startsOn = isoDate(section.year, startMonth, Number(m[1]));
      const endsOn = isoDate(section.year, endMonth, Number(m[3]));
      const id = `fpz-${SEASON_ID.get(m[5] ?? "")}-written-2`;
      // The repeated line adds nothing; it must agree with the window already read.
      if (!terms.some((t) => t.id === id && t.startsOn === startsOn && t.endsOn === endsOn)) {
        problems.push(`FPZ PDF: „${m[0]}” ne odgovara drugom pisanom terminu razdoblja`);
      }
    }
    const rest = [PERIOD, SECOND_WINDOW, EXTRA]
      .reduce((text, pattern) => text.replace(pattern, " | "), body)
      .replace(LEGEND, " ");
    for (const piece of rest.split(" | ")) {
      if (EXAM_WORDS.test(piece)) {
        problems.push(
          `FPZ PDF: tekst o ispitima nije prepoznat (${section.year}.): „${piece.trim()}”`,
        );
      }
    }
    for (const m of body.matchAll(EXTRA)) {
      const month = Number(m[2]);
      inSection(month, m[0]);
      const date = isoDate(section.year, month, Number(m[1]));
      if (date === null) {
        problems.push(`FPZ PDF: nevaljan datum u „${m[0]}”`);
        continue;
      }
      const pad = (value: string | undefined) => (value ?? "").padStart(2, "0");
      terms.push({
        faculty: "fpz",
        id: `fpz-extra-${MONTH_ABBR[month - 1]}`,
        name: "Izvanredni ispitni rok",
        startsOn: date,
        endsOn: date,
        kind: "extraordinary",
        granularity: "period",
        sourceUrl: input.calendarUrl,
        localTimeNote: `${pad(m[3])}:${m[4]}–${pad(m[5])}:${m[6]}`,
      });
    }
  }
  return { academicYear, start };
}

/** Written windows and the registration note from the exam page. */
function fromPage(
  input: FpzInput,
  terms: Term[],
  notes: RegistrationNote[],
  problems: string[],
): void {
  const flat = flatten(htmlToText(input.pageHtml));
  const text = flat.text;
  const written = new RegExp(
    `(Zimski|Ljetni|Jesenski) ispitni rok: prvi ispitni termin, pisani dio ispita: (od [^ ]+(?: (?:${MONTH_NAME_PATTERN}))? do \\d{1,2}\\. (?:${MONTH_NAME_PATTERN}) \\d{4}\\.) i drugi ispitni termin, pisani dio ispita: (od [^ ]+(?: (?:${MONTH_NAME_PATTERN}))? do \\d{1,2}\\. (?:${MONTH_NAME_PATTERN}) \\d{4}\\.)`,
    "gi",
  );
  // An announcement counts as read only when the whole pattern matched; every
  // "pisani dio ispita" mention the pattern did not consume is reported, so a
  // changed format cannot silently leave the calendar's older dates in place.
  const matches = [...text.matchAll(written)];
  const mentions = (text.match(/pisani dio ispita/gi) ?? []).length;
  if (mentions !== matches.length * 2) {
    problems.push(
      `FPZ stranica: najava pisanih termina nije prepoznata (${mentions} spomena, ${matches.length * 2} pročitano)`,
    );
  }
  for (const m of matches) {
    const season = (m[1] ?? "").toUpperCase();
    const ranges = [parseNamedRange(m[2] ?? ""), parseNamedRange(m[3] ?? "")];
    ranges.forEach((range, index) => {
      if (range === null) {
        problems.push(`FPZ stranica: pisani termin nije prepoznat u „${m[0]}”`);
        return;
      }
      const parent = terms.find(
        (term) =>
          term.granularity === "period" &&
          term.kind === "regular" &&
          term.id === `fpz-${SEASON_ID.get(season)}` &&
          term.startsOn <= range.startsOn &&
          range.endsOn <= term.endsOn,
      );
      if (parent === undefined) {
        problems.push(
          `FPZ stranica: pisani termin ${range.startsOn} nema roditeljski rok u kalendaru`,
        );
        return;
      }
      const id = `${parent.id}-written-${index + 1}`;
      const existing = terms.find((term) => term.id === id);
      const next: Term = {
        faculty: "fpz",
        id,
        name: `${SEASON_NAME.get(season)} ispitni rok – pisani dio, ${index + 1}. termin`,
        ...range,
        kind: "regular",
        granularity: "written_window",
        parentId: parent.id,
        sourceUrl: input.pageUrl,
        scopeNote: WRITTEN_SCOPE,
      };
      if (existing === undefined) terms.push(next);
      else if (existing.startsOn !== next.startsOn || existing.endsOn !== next.endsOn) {
        problems.push(
          `FPZ: stranica i kalendar se razlikuju za ${id} (${next.startsOn}–${next.endsOn} / ${existing.startsOn}–${existing.endsOn})`,
        );
      } else {
        existing.sourceUrl = next.sourceUrl;
      }
    });
  }

  for (const term of terms) {
    if (term.kind !== "extraordinary") continue;
    const [year, month, d] = term.startsOn.split("-");
    const stamp = `${d}${month}${year}`;
    if (new RegExp(`Izvanredni ispitni rok[^.]*_${stamp}\\.pdf`, "i").test(text)) {
      term.additionalSourceUrl = input.pageUrl;
    }
  }
  // File names only link the page as an additional source; a name that carries a
  // readable date the calendar does not list is a period the rules do not know.
  for (const file of text.matchAll(EXTRA_FILE)) {
    const stamp = /^(\d{2})(\d{2})(\d{4})$/.exec(file[1] ?? "");
    const date = stamp && isoDate(Number(stamp[3]), Number(stamp[2]), Number(stamp[1]));
    if (date && !terms.some((t) => t.kind === "extraordinary" && t.startsOn === date)) {
      problems.push(`FPZ stranica: izvanredni rok ${date} nije u kalendaru („${file[0]}”)`);
    }
  }

  const reg = new RegExp(
    // The whole announcement is read word for word: a changed channel, status or
    // deadline in between must not be skipped over.
    `Ispiti za kolegije (zimskog|ljetnog) semestra moći će se prijavljivat od (\\d{1,2})\\. (${MONTH_NAME_PATTERN}) (\\d{4})\\. u (\\d{1,2})\\.(\\d{2}) sati putem ISVU Studomata, a kada kolegiji uđu u status od ?slušano\\. Redoviti studenti, studenti u izvanrednom statusu i polaznici razlikovne godine mogu prijavit i odjavit ispit najkasnije tri \\(3\\) dana prije zakazanog ispitnog termina putem ISVU Studomata\\.`,
    "i",
  );
  const announcements = (text.match(/moći će se prijavljivat/gi) ?? []).length;
  if (announcements > 1) {
    problems.push(`FPZ: više najava prijave ispita (${announcements}), čita se samo jedna`);
  }
  const r = reg.exec(text);
  for (const unread of findUnread(flat, [written, EXTRA_FILE, reg], {
    restriction: RESTRICTION_WORDS,
  })) {
    problems.push(describeUnread("FPZ stranica", unread));
  }
  // What none of the page rules consumed must not speak about exams or registration.
  const rest = [written, EXTRA_FILE, new RegExp(reg.source, "gi")]
    .reduce((t, pattern) => t.replace(pattern, " | "), text)
    .split(" | ");
  for (const piece of rest) {
    if (PAGE_WORDS.test(piece)) {
      problems.push(`FPZ stranica: tekst o ispitima nije prepoznat: „${quote(piece)}”`);
    }
  }
  if (r && monthFromName(r[3] ?? "") !== null) {
    const semester = SEMESTER_PLURAL.get(r[1] ?? "");
    notes.push({
      faculty: "fpz",
      sourceUrl: input.pageUrl,
      note: `Prijave ${semester} ispita od ${r[2]}. ${r[3]} ${r[4]}. u ${r[5]}:${r[6]}, nakon statusa odslušano. Prijava i odjava najkasnije tri dana prije zakazanog ispitnog termina.`,
    });
  } else {
    problems.push("FPZ: napomena o prijavi ispita nije pronađena");
  }
}

/** Rules for FPZ: academic calendar PDF (text layer) plus the exam page. */
export function extractFpz(input: FpzInput): Extraction {
  const terms: Term[] = [];
  const registrationNotes: RegistrationNote[] = [];
  const problems: string[] = [];
  const all: Term[] = [];
  const { academicYear, start } = fromCalendar(input, all, problems);
  if (academicYear === "") problems.push("FPZ: akademska godina nije pronađena u kalendaru");
  if (start === null) problems.push("FPZ: početak nastave nije pronađen, koristi se 1. listopada");
  // The calendar also lists the autumn period before the year starts; ids must be
  // unique, so what lies completely outside the academic year goes out first.
  const window = academicWindow(academicYear, start ?? undefined);
  const findings: CheckFinding[] = [];
  for (const term of all) {
    const outside =
      window !== null && (term.endsOn < window.startsOn || term.startsOn > window.endsOn);
    const previousAutumn =
      (term.id === PREVIOUS_AUTUMN || term.parentId === PREVIOUS_AUTUMN) &&
      window !== null &&
      term.endsOn < window.startsOn;
    if (outside && !previousAutumn) {
      // Anything else outside the year contradicts the calendar's own heading.
      problems.push(
        `FPZ PDF: ${term.id} ${term.startsOn}–${term.endsOn} izvan akademske godine ${academicYear}`,
      );
    } else if (outside) {
      findings.push({
        code: "OUTSIDE_ACADEMIC_YEAR",
        termId: term.id,
        detail: `${term.startsOn}–${term.endsOn} izvan ${window.startsOn}–${window.endsOn}`,
        action: "omitted",
      });
    } else {
      terms.push(term);
    }
  }
  fromPage(input, terms, registrationNotes, problems);
  for (const term of terms) {
    if (
      term.granularity === "period" &&
      term.kind === "regular" &&
      !terms.some((t) => t.parentId === term.id)
    ) {
      problems.push(`FPZ: pisani termini nisu pronađeni uz ${term.id}`);
    }
  }
  return {
    academicYear,
    ...(start !== null ? { startOfClasses: start } : {}),
    terms,
    registrationNotes,
    problems,
    findings,
  };
}
