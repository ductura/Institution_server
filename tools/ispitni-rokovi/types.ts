export type TermKind = "regular" | "preterm" | "extraordinary";
export type TermGranularity = "period" | "written_window";

/** One exam period in the shape of `ductura-local-calendar-proposal/1`. */
export type Term = {
  faculty: string;
  id: string;
  name: string;
  startsOn: string;
  endsOn: string;
  kind: TermKind;
  granularity: TermGranularity;
  sourceUrl: string;
  scopeNote?: string;
  localTimeNote?: string;
  additionalSourceUrl?: string;
  parentId?: string;
};

export type RegistrationNote = { faculty: string; sourceUrl: string; note: string };

export type SourceConfig = {
  key: string;
  name: string;
  /** Page with exam periods; empty when no source was verified. */
  examPageUrl: string;
  /** PDF academic calendar; empty when none was verified. */
  academicCalendarUrl: string;
  /** Name of the rule set in `extractors.ts`; empty when none exists yet. */
  extractor: string;
  limitations: string[];
};

export type FetchedSource = { url: string; sha256: string; bytes: Uint8Array };

export type Extraction = {
  academicYear: string;
  /** ISO start of classes when the source states it; the academic window starts there. */
  startOfClasses?: string;
  terms: Term[];
  registrationNotes: RegistrationNote[];
  /** Rules that did not match something expected: goes to the "manual" report. */
  problems: string[];
  /** What the rules themselves left out (e.g. a period before the academic year). */
  findings?: CheckFinding[];
};

export type CheckFinding = {
  code:
    | "OUTSIDE_ACADEMIC_YEAR"
    | "END_BEFORE_START"
    | "WINDOW_OUTSIDE_PARENT"
    | "PARENT_MISSING"
    | "DUPLICATE_ID"
    | "INVALID_DATE";
  termId: string;
  detail: string;
  /** "omitted": the term is not in the proposal; "kept": it is, but needs a person. */
  action: "omitted" | "kept";
};

export type Proposal = {
  schema: "ductura-local-calendar-proposal/1";
  academicYear: string;
  verifiedOn: string;
  timezone: "Europe/Zagreb";
  dateSemantics: string;
  demoOnly: true;
  notApiPayload: true;
  faculties: {
    key: string;
    name: string;
    sourceUrl: string;
    academicCalendarUrl?: string;
  }[];
  terms: Term[];
  registrationNotes: RegistrationNote[];
  limitations: string[];
};

export type TermChange = { id: string; field: string; before: string; after: string };

export type DiffReport = {
  firstRun: boolean;
  added: string[];
  removed: string[];
  changed: TermChange[];
};

export type SourceReport = {
  url: string;
  sha256: string;
  /** null on the first run (no previous hash). */
  changed: boolean | null;
};

export type FacultyReport = {
  key: string;
  status: "ok" | "manual";
  /** Why the source goes to manual handling (empty when status is ok). */
  manualReasons: string[];
  sources: SourceReport[];
  checks: CheckFinding[];
  diff: DiffReport;
};

export type RunReport = {
  generatedAt: string;
  faculties: FacultyReport[];
};

export type RunState = { hashes: Record<string, string>; proposals: Record<string, Proposal> };
