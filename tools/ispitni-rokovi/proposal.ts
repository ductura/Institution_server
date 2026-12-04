import type { DiffReport, Proposal, SourceConfig, Term, TermChange } from "./types.ts";

const granularityOrder = (term: Term): number => (term.granularity === "period" ? 0 : 1);

export function sortTerms(terms: Term[]): Term[] {
  return [...terms].sort(
    (a, b) =>
      a.startsOn.localeCompare(b.startsOn) ||
      granularityOrder(a) - granularityOrder(b) ||
      b.endsOn.localeCompare(a.endsOn) ||
      a.id.localeCompare(b.id),
  );
}

export function buildProposal(args: {
  source: SourceConfig;
  academicYear: string;
  verifiedOn: string;
  terms: Term[];
  registrationNotes: Proposal["registrationNotes"];
}): Proposal {
  const { source } = args;
  return {
    schema: "ductura-local-calendar-proposal/1",
    academicYear: args.academicYear,
    verifiedOn: args.verifiedOn,
    timezone: "Europe/Zagreb",
    dateSemantics: "Oba kraja uključiva; datumi bez vremena osim napomena.",
    demoOnly: true,
    notApiPayload: true,
    faculties: [
      {
        key: source.key,
        name: source.name,
        sourceUrl: source.examPageUrl,
        ...(source.academicCalendarUrl === ""
          ? {}
          : { academicCalendarUrl: source.academicCalendarUrl }),
      },
    ],
    terms: sortTerms(args.terms),
    registrationNotes: args.registrationNotes,
    limitations: source.limitations,
  };
}

/** Differences of the terms to the previous run (by id); `previous` null on the first run. */
export function diffProposals(previous: Proposal | null, next: Proposal): DiffReport {
  if (previous === null) {
    return { firstRun: true, added: next.terms.map((t) => t.id), removed: [], changed: [] };
  }
  const before = new Map(previous.terms.map((t) => [t.id, t]));
  const after = new Map(next.terms.map((t) => [t.id, t]));
  const changed: TermChange[] = [];
  for (const [id, term] of after) {
    const old = before.get(id);
    if (old === undefined) continue;
    for (const field of Object.keys({ ...old, ...term }) as (keyof Term)[]) {
      if (old[field] !== term[field]) {
        changed.push({
          id,
          field,
          before: String(old[field] ?? ""),
          after: String(term[field] ?? ""),
        });
      }
    }
  }
  return {
    firstRun: false,
    added: [...after.keys()].filter((id) => !before.has(id)),
    removed: [...before.keys()].filter((id) => !after.has(id)),
    changed,
  };
}
