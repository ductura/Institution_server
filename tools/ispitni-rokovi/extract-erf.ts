import { impossibleDatesAndTimes, normalizeText, parseNumericRange } from "./croatian-dates.ts";
import { contentElement, htmlToText } from "./html-text.ts";
import type { Extraction, RegistrationNote, Term } from "./types.ts";
import { describeUnread } from "./unread-rest.ts";

const SEASON_ID = new Map([
  ["Zimski", "winter"],
  ["Ljetni", "summer"],
  ["Jesenski", "autumn"],
]);
const SEMESTER_NOTE = new Map([
  ["zimskom", "zimskog"],
  ["ljetnom", "ljetnog"],
]);
// The only scope restrictions the rules understand; any other wording goes to a person.
const SEMESTER_QUALIFIER = /^odnosi se na kolegije koji se izvode u (zimskom|ljetnom) semestru$/;
const ALL_PROGRAMS = /^svi studiji$/i;

// Every line of the content element is read in full by exactly one of these rules or by
// `KNOWN_TEXT`; any other line goes to a person (whitelist, see `unread-rest.ts`).
const HEADING = /^Ispitni (predrok|rok)(?: \(([^()]*)\))? u ak\. god\. (\d{4})\.\/(\d{4})\.?$/i;
const TERM_LINE =
  /^(Zimski|Ljetni|Jesenski) ispitni (predrok|rok): ([\d.\s–]+\d{4})\.?(?: \(([^()]*)\))?$/;
// The registration rule is read only as the whole sentence: any change in its wording
// (another hour, another channel, an added exception) goes to a person.
const REGISTRATION =
  /^Ispiti se mogu prijaviti i odjaviti putem Studomata najkasnije do 12 sati zadnjeg radnog dana prije ispitnog roka, stoga vikendom i\/ili blagdanima nije moguće izvršiti prijavu\/odjavu ispita ukoliko je riječ o ispitnom roku koji se održava neposredno nakon neradnog dana\.$/;
/** The page title of the content element: it starts the section the rules read. */
const TITLE = "Ispitni rokovi";
/**
 * Text of the content element known to carry no calendar data, word for word as on the
 * page of 4 December 2026. A changed sentence is unknown text and goes to a person.
 */
const KNOWN_TEXT = new Set([
  "Prijava i odjava ispita",
  "Ukoliko student odjavi ispit putem Studomata smatra se da student ispit nije niti prijavio (ne računa se kao izlazak na ispit).",
  'Student koji ne odjavi ispit putem Studomata i ne pristupi ispitu nastavnik će u Nastavničkom portalu evidentirati "0" (0 = "nije pristupio ispitu"), te je time student evidentiran kao da na tom ispitnom roku nije zadovoljio (računa se kao izlazak na ispit).',
  "Broj izlazaka na ispit",
  "Ispit iz istog kolegija može se polagati najviše 4 puta. Četvrti put ispit se polaže pred ispitnim povjerenstvom. Student koji četvrti put nije položio ispit iz istog kolegija, obvezan je, u odgovarajućem semestru iduće akademske godine, ponovno upisati i odslušati taj kolegij, a polaganju ispita ne može pristupiti prije nego što izvrši svoje obveze sukladno studijskom programu.",
  "Postupak polaganja izbornog predmeta na drugoj sastavnici Sveučilišta u Zagrebu",
  "Prije polaganja izbornog kolegija na drugoj sastavnici Sveučilišta u Zagrebu student je dužan u studentskoj službi matičnog fakulteta (ERF) ovjeriti prijavnicu (može se nabaviti na porti Fakulteta). Nakon položenog ispita ovjerenu prijavnicu s potpisom nastavnika potrebno je ovjeriti u studentskoj službi fakulteta na kojem se polaže ispit te istu dostaviti u studentsku službu matičnog fakulteta (ERF)",
]);
/** Periods the page lists every year (winter and summer pre-term, three regular periods). */
const REQUIRED_TERMS = [
  "erf-winter-pre",
  "erf-summer-pre",
  "erf-winter",
  "erf-summer",
  "erf-autumn",
];
/** Quoted source text in a problem is cut, so a report stays readable. */
const quote = (text: string) => (text.length > 160 ? `${text.slice(0, 157)}…` : text);

/** Rules for the exam page of ERF (`examPageUrl`), HTML only. */
export function extractErf(html: string, pageUrl: string): Extraction {
  const problems: string[] = [];
  // Only the content element is the section; the site's header, menus and footer are not.
  const content = contentElement(html, "text", TITLE);
  if (content === null) {
    problems.push(`ERF: sadržaj stranice („${TITLE}”) nije pronađen ili nije jednoznačan`);
  }
  for (const value of impossibleDatesAndTimes(htmlToText(content ?? ""))) {
    problems.push(`ERF: ${value}`);
  }
  const lines = htmlToText(content ?? "")
    .split("\n")
    .map(normalizeText)
    .filter((line) => line !== "");
  const terms: Term[] = [];
  const registrationNotes: RegistrationNote[] = [];
  let academicYear = "";
  let allPrograms = false;
  /** Kind of the current heading; null before any heading or after one that was not read. */
  let headingKind: "predrok" | "rok" | null = null;
  let headingSeen = false;

  lines.forEach((line, index) => {
    if (index === 0 && line === TITLE) return;
    if (KNOWN_TEXT.has(line)) return;
    const heading = HEADING.exec(line);
    if (heading) {
      const year = `${heading[3]}/${heading[4]}`;
      if (Number(heading[4]) !== Number(heading[3]) + 1) {
        problems.push(`ERF: akademska godina nije valjana u naslovu „${line}”`);
      } else if (academicYear !== "" && academicYear !== year) {
        problems.push(`ERF: naslovi navode različite akademske godine (${academicYear}, ${year})`);
      }
      if (academicYear === "") academicYear = year;
      const qualifier = heading[2];
      allPrograms = qualifier !== undefined && ALL_PROGRAMS.test(qualifier.trim());
      if (qualifier !== undefined && !allPrograms) {
        problems.push(`ERF: ograničenje u naslovu nije prepoznato: „${line}”`);
      }
      headingSeen = true;
      headingKind = (heading[1] ?? "").toLowerCase() === "predrok" ? "predrok" : "rok";
      return;
    }
    if (/^Ispitni (predrok|rok)\b/i.test(line)) {
      // A heading in another shape must not leave the previous heading's scope in force
      // for the terms below it.
      problems.push(`ERF: naslov roka nije prepoznat: „${quote(line)}”`);
      headingSeen = true;
      headingKind = null;
      return;
    }
    const match = TERM_LINE.exec(line);
    if (match) {
      const season = match[1] ?? "";
      const pre = match[2] === "predrok";
      const range = parseNumericRange(match[3] ?? "");
      if (range === null) {
        problems.push(`ERF: datum nije prepoznat u retku „${line}”`);
        return;
      }
      if (!headingSeen) {
        problems.push(`ERF: rok bez naslova akademske godine: „${line}”`);
        return;
      }
      if (headingKind === null) {
        problems.push(`ERF: rok ispod neprepoznatog naslova: „${line}”`);
        return;
      }
      if (headingKind !== match[2]) {
        problems.push(`ERF: vrsta roka ne odgovara naslovu „Ispitni ${headingKind}”: „${line}”`);
        return;
      }
      // A nonempty qualifier that is not understood must not be dropped: it would publish
      // a broader applicability than the source states.
      const qualifier = match[4]?.trim();
      const semester = qualifier === undefined ? null : SEMESTER_QUALIFIER.exec(qualifier);
      if (qualifier !== undefined && semester === null) {
        problems.push(`ERF: ograničenje roka nije prepoznato: „${line}”`);
        return;
      }
      const scope = [
        semester ? `Kolegiji ${SEMESTER_NOTE.get(semester[1] ?? "")} semestra` : "",
        allPrograms ? "svi studiji" : "",
      ].filter((part) => part !== "");
      const note = scope.join("; ");
      terms.push({
        faculty: "erf",
        id: `erf-${SEASON_ID.get(season)}${pre ? "-pre" : ""}`,
        name: `${season} ispitni ${pre ? "predrok" : "rok"}`,
        ...range,
        kind: pre ? "preterm" : "regular",
        granularity: "period",
        sourceUrl: pageUrl,
        ...(note === "" ? {} : { scopeNote: `${note.charAt(0).toUpperCase()}${note.slice(1)}.` }),
      });
      return;
    }
    if (/^(Zimski|Ljetni|Jesenski) ispitni (predrok|rok)\b/.test(line)) {
      problems.push(`ERF: redak s rokom nije prepoznat: „${line}”`);
      return;
    }
    if (REGISTRATION.test(line)) {
      if (registrationNotes.length > 0) {
        problems.push("ERF: pravilo prijave navedeno više puta");
        return;
      }
      registrationNotes.push({
        faculty: "erf",
        sourceUrl: pageUrl,
        note: "Prijava/odjava putem Studomata do 12:00 posljednjeg radnog dana prije konkretnog ispitnog roka.",
      });
      return;
    }
    // Whitelist: a line no rule reads in full goes to a person, whatever it says.
    problems.push(describeUnread("ERF", { kind: "unknown", text: line }));
  });

  // Every period the page has always listed must be there: a missing line is a source in
  // another shape, not a year without that period.
  for (const id of REQUIRED_TERMS) {
    if (!terms.some((term) => term.id === id)) problems.push(`ERF: rok ${id} nije pronađen`);
  }
  if (academicYear === "") problems.push("ERF: akademska godina nije pronađena");
  if (terms.length === 0) problems.push("ERF: nijedan ispitni rok nije prepoznat");
  if (registrationNotes.length === 0) problems.push("ERF: napomena o prijavi nije pronađena");
  return { academicYear, terms, registrationNotes, problems };
}
