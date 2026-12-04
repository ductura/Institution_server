import { isoDate, isoTime } from "./croatian-dates.ts";
import type { CheckFinding, Term } from "./types.ts";

export type AcademicWindow = { startsOn: string; endsOn: string };

/** `2026/2027` -> 1 October 2026 .. 30 September 2027 unless the start of classes is known. */
export function academicWindow(
  academicYear: string,
  startOfClasses?: string,
): AcademicWindow | null {
  const m = /^(\d{4})\/(\d{4})$/.exec(academicYear);
  if (!m || Number(m[2]) !== Number(m[1]) + 1) return null;
  return { startsOn: startOfClasses ?? `${m[1]}-10-01`, endsOn: `${m[2]}-09-30` };
}

/** A real calendar day in `YYYY-MM-DD` (the shared check of `isoDate`, not only the shape). */
const realDay = (value: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return m !== null && isoDate(Number(m[1]), Number(m[2]), Number(m[3])) === value;
};
/** `HH:MM–HH:MM` of real times, the end after the start. */
const realTimes = (value: string) => {
  const m = /^(\d{2}):(\d{2})–(\d{2}):(\d{2})$/.exec(value);
  if (m === null) return false;
  const from = isoTime(Number(m[1]), Number(m[2]));
  const to = isoTime(Number(m[3]), Number(m[4]));
  return (
    from !== null &&
    to !== null &&
    from === `${m[1]}:${m[2]}` &&
    to === `${m[3]}:${m[4]}` &&
    from < to
  );
};

/**
 * Checks of the proposal: date outside the academic year, end before start,
 * sub-term outside its parent, missing parent, duplicate id. Terms that lie
 * completely outside the academic year (or repeat an id, or carry a day or time that
 * does not exist, such as 2027-02-29 or 24:00)
 * are omitted, the rest are kept; every finding sends the faculty to manual
 * handling in `runCollector` (fail closed).
 */
export function checkTerms(
  terms: Term[],
  window: AcademicWindow | null,
): { terms: Term[]; findings: CheckFinding[] } {
  const findings: CheckFinding[] = [];
  const seen = new Set<string>();
  const kept: Term[] = [];
  for (const term of terms) {
    if (seen.has(term.id)) {
      findings.push({
        code: "DUPLICATE_ID",
        termId: term.id,
        detail: "isti id dvaput",
        action: "omitted",
      });
      continue;
    }
    seen.add(term.id);
    // Whatever rule produced it, a term reaches a proposal only with real days and times.
    if (
      !realDay(term.startsOn) ||
      !realDay(term.endsOn) ||
      (term.localTimeNote !== undefined && !realTimes(term.localTimeNote))
    ) {
      findings.push({
        code: "INVALID_DATE",
        termId: term.id,
        detail: `${term.startsOn}–${term.endsOn}${term.localTimeNote === undefined ? "" : ` ${term.localTimeNote}`}`,
        action: "omitted",
      });
      continue;
    }
    if (term.endsOn < term.startsOn) {
      findings.push({
        code: "END_BEFORE_START",
        termId: term.id,
        detail: `${term.startsOn}–${term.endsOn}`,
        action: "kept",
      });
    }
    if (window !== null) {
      if (term.endsOn < window.startsOn || term.startsOn > window.endsOn) {
        findings.push({
          code: "OUTSIDE_ACADEMIC_YEAR",
          termId: term.id,
          detail: `${term.startsOn}–${term.endsOn} izvan ${window.startsOn}–${window.endsOn}`,
          action: "omitted",
        });
        continue;
      }
      if (term.startsOn < window.startsOn || term.endsOn > window.endsOn) {
        findings.push({
          code: "OUTSIDE_ACADEMIC_YEAR",
          termId: term.id,
          detail: `${term.startsOn}–${term.endsOn} djelomično izvan ${window.startsOn}–${window.endsOn}`,
          action: "kept",
        });
      }
    }
    kept.push(term);
  }
  const byId = new Map(kept.map((term) => [term.id, term]));
  for (const term of kept) {
    if (term.parentId === undefined) continue;
    const parent = byId.get(term.parentId);
    if (parent === undefined) {
      findings.push({
        code: "PARENT_MISSING",
        termId: term.id,
        detail: term.parentId,
        action: "kept",
      });
    } else if (term.startsOn < parent.startsOn || term.endsOn > parent.endsOn) {
      findings.push({
        code: "WINDOW_OUTSIDE_PARENT",
        termId: term.id,
        detail: `${term.startsOn}–${term.endsOn} izvan ${parent.id} ${parent.startsOn}–${parent.endsOn}`,
        action: "kept",
      });
    }
  }
  return { terms: kept, findings };
}
