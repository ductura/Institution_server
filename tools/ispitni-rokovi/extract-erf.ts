import { normalizeText, parseNumericRange } from "./croatian-dates.ts";
import { htmlToText } from "./html-text.ts";
import type { Extraction, RegistrationNote, Term } from "./types.ts";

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

const HEADING = /^Ispitni (predrok|rok)(?: \((.*?)\))? u ak\. god\. (\d{4})\.\/(\d{4})\.?$/i;
const TERM_LINE =
  /^(Zimski|Ljetni|Jesenski) ispitni (predrok|rok): ([\d.\s–]+\d{4})\.?(?: \((.*)\))?$/;
const REGISTRATION = /do 12 sati zadnjeg radnog dana prije ispitnog roka/i;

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
  let headingSeen = false;

  for (const line of lines) {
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
      continue;
    }
    const match = TERM_LINE.exec(line);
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
    if (REGISTRATION.test(line) && registrationNotes.length === 0) {
      registrationNotes.push({
        faculty: "erf",
        sourceUrl: pageUrl,
        note: "Prijava/odjava putem Studomata do 12:00 posljednjeg radnog dana prije konkretnog ispitnog roka.",
      });
    }
  }

  if (academicYear === "") problems.push("ERF: akademska godina nije pronađena");
  if (terms.length === 0) problems.push("ERF: nijedan ispitni rok nije prepoznat");
  if (registrationNotes.length === 0) problems.push("ERF: napomena o prijavi nije pronađena");
  return { academicYear, terms, registrationNotes, problems };
}
