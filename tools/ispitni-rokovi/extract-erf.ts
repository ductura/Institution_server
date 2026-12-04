import { normalizeText, parseNumericRange } from "./croatian-dates.ts";
import { htmlToText } from "./html-text.ts";
import type { Extraction, RegistrationNote, Term } from "./types.ts";
import { describeUnread, findUnread, flatten, type Unread } from "./unread-rest.ts";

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

// The line rules are not anchored: what stands before or after the recognised part of a
// line is checked by `unreadOf` and sends the line to a person (fail closed).
const HEADING = /Ispitni (predrok|rok)(?: \(([^()]*)\))? u ak\. god\. (\d{4})\.\/(\d{4})\.?/i;
const TERM_LINE =
  /(Zimski|Ljetni|Jesenski) ispitni (predrok|rok): ([\d.\s–]+\d{4})\.?(?: \(([^()]*)\))?/;
// The registration rule is read only as the whole sentence: any change in its wording
// (another hour, another channel, an added exception) goes to a person.
const REGISTRATION =
  /Ispiti se mogu prijaviti i odjaviti putem Studomata najkasnije do 12 sati zadnjeg radnog dana prije ispitnog roka, stoga vikendom i\/ili blagdanima nije moguće izvršiti prijavu\/odjavu ispita ukoliko je riječ o ispitnom roku koji se održava neposredno nakon neradnog dana\./;
/**
 * A line none of the rules above read must not carry calendar data: an exam-period
 * word, an academic year, a numeric date or a registration hour sends it to a person.
 * Plain prose (titles, consequences of not deregistering) passes.
 */
const CALENDAR_WORDS =
  /predrok|\brok\b|\brokovi\b.*\d|ak\. ?god|\d{1,2}\.\s?\d{1,2}\.|\bdo \d{1,2}(?:[:.]\d{2})? sat/i;
/**
 * A line none of the rules read must not narrow or widen who the terms apply to either:
 * a semester, a study programme, a year of study, "samo", "vrijedi", "osim" or "odnosi se
 * na" sends it to a person, so a separate restriction is never dropped silently.
 */
const SCOPE_WORDS =
  /semest|studij|godin|godišt|\bsamo\b|vrijed|\bva[žz][ie]\b|\bosim\b|\bizuzev|odnos[ie] se na/i;
/** Quoted source text in a problem is cut, so a report stays readable. */
const quote = (text: string) => (text.length > 160 ? `${text.slice(0, 157)}…` : text);
/** What a line rule left unread on its line, through the rule shared by all extractors. */
const unreadOf = (line: string, rule: RegExp): Unread | undefined =>
  findUnread(flatten(line), [rule])[0];

/** Rules for the exam page of ERF (`examPageUrl`), HTML only. */
export function extractErf(html: string, pageUrl: string): Extraction {
  const lines = htmlToText(html)
    .split("\n")
    .map(normalizeText)
    .filter((line) => line !== "");
  const terms: Term[] = [];
  const registrationNotes: RegistrationNote[] = [];
  const problems: string[] = [];
  let academicYear = "";
  let allPrograms = false;
  /** Kind of the current heading; null before any heading or after one that was not read. */
  let headingKind: "predrok" | "rok" | null = null;
  let headingSeen = false;

  for (const line of lines) {
    const heading = HEADING.exec(line);
    const headingRest = heading ? unreadOf(line, HEADING) : undefined;
    if (heading && headingRest !== undefined) {
      // A heading with more text than the rule reads is a heading in another shape.
      problems.push(`ERF: naslov roka nije prepoznat: „${quote(line)}”`);
      problems.push(describeUnread("ERF", headingRest));
      headingSeen = true;
      headingKind = null;
      continue;
    }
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
      continue;
    }
    if (/^Ispitni (predrok|rok)\b/i.test(line)) {
      // A heading in another shape must not leave the previous heading's scope in force
      // for the terms below it.
      problems.push(`ERF: naslov roka nije prepoznat: „${line}”`);
      headingSeen = true;
      headingKind = null;
      continue;
    }
    const match = TERM_LINE.exec(line);
    const termRest = match ? unreadOf(line, TERM_LINE) : undefined;
    if (termRest !== undefined) {
      problems.push(describeUnread("ERF", termRest));
      continue;
    }
    if (match) {
      const season = match[1] ?? "";
      const pre = match[2] === "predrok";
      const range = parseNumericRange(match[3] ?? "");
      if (range === null) {
        problems.push(`ERF: datum nije prepoznat u retku „${line}”`);
        continue;
      }
      if (!headingSeen) {
        problems.push(`ERF: rok bez naslova akademske godine: „${line}”`);
        continue;
      }
      if (headingKind === null) {
        problems.push(`ERF: rok ispod neprepoznatog naslova: „${line}”`);
        continue;
      }
      if (headingKind !== match[2]) {
        problems.push(`ERF: vrsta roka ne odgovara naslovu „Ispitni ${headingKind}”: „${line}”`);
        continue;
      }
      // A nonempty qualifier that is not understood must not be dropped: it would publish
      // a broader applicability than the source states.
      const qualifier = match[4]?.trim();
      const semester = qualifier === undefined ? null : SEMESTER_QUALIFIER.exec(qualifier);
      if (qualifier !== undefined && semester === null) {
        problems.push(`ERF: ograničenje roka nije prepoznato: „${line}”`);
        continue;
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
      continue;
    }
    if (/^(Zimski|Ljetni|Jesenski) ispitni (predrok|rok)\b/.test(line)) {
      problems.push(`ERF: redak s rokom nije prepoznat: „${line}”`);
      continue;
    }
    if (REGISTRATION.test(line)) {
      const rest = unreadOf(line, REGISTRATION);
      if (rest !== undefined) {
        problems.push(describeUnread("ERF", rest));
        continue;
      }
      if (registrationNotes.length > 0) {
        problems.push("ERF: pravilo prijave navedeno više puta");
        continue;
      }
      registrationNotes.push({
        faculty: "erf",
        sourceUrl: pageUrl,
        note: "Prijava/odjava putem Studomata do 12:00 posljednjeg radnog dana prije konkretnog ispitnog roka.",
      });
      continue;
    }
    if (CALENDAR_WORDS.test(line)) {
      problems.push(`ERF: redak s podacima o rokovima nije prepoznat: „${quote(line)}”`);
    } else if (SCOPE_WORDS.test(line)) {
      problems.push(`ERF: redak s ograničenjem nije prepoznat: „${quote(line)}”`);
    }
  }

  if (academicYear === "") problems.push("ERF: akademska godina nije pronađena");
  if (terms.length === 0) problems.push("ERF: nijedan ispitni rok nije prepoznat");
  if (registrationNotes.length === 0) problems.push("ERF: napomena o prijavi nije pronađena");
  return { academicYear, terms, registrationNotes, problems };
}
