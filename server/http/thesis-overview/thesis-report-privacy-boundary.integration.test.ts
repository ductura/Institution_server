import { afterEach, describe, expect, it } from "vitest";

import { type WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createThesisOverviewRoutesFor } from "./index.ts";

// NF-A-IZVJESCE-DEKANAT-SRV-TEST: an independent regression of the privacy
// boundary of the dean's report (docs/contracts/thesis-report-v1.md), point 2
// of the review c.7609631319. The expected values come from invented works
// counted here, never from the code under test: no disclosure model, no CSV
// writer, no schema of the contract. The attack builds its own relations from
// the answers and fails when its search runs over budget. Passing it is a
// regression of the contract, not a proof of anonymity. Every name and number
// is invented.
//   G1  a group below five is "<5" (0 to 4); no number from 1 to 4 is shown;
//   G2  a hidden count is null in JSON and "x" in CSV, is at least 5, and no
//       "<5" from 1 to 4 can be worked out from the shown counts;
//   G3  the CSV gives the same cells as the JSON;
//   G4  a year's row is the same in the answer for all years and for that year;
//   G5  a 503 carries no part of the report;
//   G6  a 503 never passes as a report.

const TOKEN = "P".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const ORIGIN = "https://ductura.example.invalid";

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

// --- Invented faculties -------------------------------------------------------

type Stage = "none" | "submitted_to_office" | "defense_scheduled" | "defended";
const STAGES: readonly Stage[] = ["none", "submitted_to_office", "defense_scheduled", "defended"];
const TYPES = ["bachelor_thesis", "master_thesis", "specialist_thesis", "doctoral_thesis"];
type Term = {
  name: string;
  startsOn: string;
};
type Work = {
  year: string;
  type: string;
  stage: Stage;
  term: Term | null;
};
type Faculty = {
  works: Work[];
  /** Per academic year: courses and active assignments. */
  courses: Map<string, readonly [number, number]>;
};

/** The rows of app.read_thesis_report for a faculty, counted here. */
function rowsOf(faculty: Faculty): object[] {
  const rows: object[] = [];
  const line = (year: string, dimension: string, key: string, extra: object) => ({
    academicYear: year,
    dimension,
    groupKey: key,
    groupStart: null,
    works: 0,
    submitted: 0,
    defended: 0,
    courses: 0,
    activeAssignments: 0,
    ...extra,
  });
  const years = new Set([...faculty.works.map((w) => w.year), ...faculty.courses.keys()]);
  for (const year of years) {
    const own = faculty.works.filter((w) => w.year === year);
    const counted = (ws: Work[]) => ({
      works: ws.length,
      submitted: ws.filter((w) => w.stage !== "none").length,
      defended: ws.filter((w) => w.stage === "defended").length,
    });
    const [courses, activeAssignments] = faculty.courses.get(year) ?? [0, 0];
    rows.push(line(year, "academic_year", year, { ...counted(own), courses, activeAssignments }));
    for (const type of TYPES) {
      const ws = own.filter((w) => w.type === type);
      if (ws.length > 0) rows.push(line(year, "work_type", type, counted(ws)));
    }
    for (const stage of STAGES) {
      const ws = own.filter((w) => w.stage === stage);
      if (ws.length > 0) rows.push(line(year, "stage", stage, counted(ws)));
    }
    const terms = new Map<string, Work[]>();
    for (const w of own)
      if (w.term !== null) {
        const id = termId(w.term.name, w.term.startsOn);
        terms.set(id, [...(terms.get(id) ?? []), w]);
      }
    for (const ws of terms.values()) {
      const term = ws[0]?.term as Term;
      rows.push({
        ...line(year, "exam_term", term.name, counted(ws)),
        groupStart: term.startsOn,
      });
    }
  }
  return rows;
}

const termId = (name: string, startsOn: string) => `${name}|${startsOn}`;

type Truth = {
  years: Map<string, Record<YearColumn, number>>;
  types: Map<string, Record<TypeColumn, number>>;
  stages: Map<string, number>;
  terms: Map<string, Record<TermColumn, number>>;
};
type YearColumn = "works" | "submitted" | "defended" | "courses" | "activeAssignments";
type TypeColumn = "works" | "submitted" | "defended";
type TermColumn = "works" | "defended";

/** The true counts of one answer: all years (null) or one year. */
function truthOf(faculty: Faculty, only: string | null): Truth {
  const ws = faculty.works.filter((w) => only === null || w.year === only);
  const truth: Truth = { years: new Map(), types: new Map(), stages: new Map(), terms: new Map() };
  const years = new Set([...faculty.works.map((w) => w.year), ...faculty.courses.keys()]);
  for (const year of years) {
    if (only !== null && year !== only) continue;
    const own = ws.filter((w) => w.year === year);
    const [courses, activeAssignments] = faculty.courses.get(year) ?? [0, 0];
    truth.years.set(year, {
      works: own.length,
      submitted: own.filter((w) => w.stage !== "none").length,
      defended: own.filter((w) => w.stage === "defended").length,
      courses,
      activeAssignments,
    });
  }
  for (const w of ws) {
    const type = truth.types.get(w.type) ?? { works: 0, submitted: 0, defended: 0 };
    type.works += 1;
    if (w.stage !== "none") type.submitted += 1;
    if (w.stage === "defended") type.defended += 1;
    truth.types.set(w.type, type);
    truth.stages.set(w.stage, (truth.stages.get(w.stage) ?? 0) + 1);
    if (w.term !== null) {
      const id = termId(w.term.name, w.term.startsOn);
      const term = truth.terms.get(id) ?? { works: 0, defended: 0 };
      term.works += 1;
      if (w.stage === "defended") term.defended += 1;
      truth.terms.set(id, term);
    }
  }
  return truth;
}

/** A small seeded generator (mulberry32), so every run sees the same faculties. */
function randomOf(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
  const pick = <T>(items: readonly T[]): T => items[int(0, items.length - 1)] as T;
  return { next, int, pick };
}

const ALL_YEARS = ["2023/2024", "2024/2025", "2025/2026", "2026/2027"];
const ALL_TERMS: readonly Term[] = [
  { name: "Jesenski rok", startsOn: "2025-09-01" },
  { name: "Zimski rok", startsOn: "2026-02-02" },
  { name: "Ljetni rok", startsOn: "2026-06-15" },
  { name: "Zimski rok", startsOn: "2027-02-01" },
];

function facultyOf(seed: number): Faculty {
  const r = randomOf(seed);
  const first = r.int(0, 2);
  const years = ALL_YEARS.slice(first, first + r.int(1, 3));
  const types = TYPES.slice(r.int(0, 2), 4).slice(0, r.int(1, 3));
  const terms = ALL_TERMS.filter(() => r.next() < 0.7);
  const works: Work[] = [];
  const courses = new Map<string, readonly [number, number]>();
  for (const year of years) {
    const n = r.next() < 0.35 ? r.int(1, 4) : r.int(3, 16);
    for (let i = 0; i < n; i += 1) {
      const roll = r.next();
      const stage: Stage =
        roll < 0.3
          ? "none"
          : roll < 0.45
            ? "submitted_to_office"
            : roll < 0.75
              ? "defense_scheduled"
              : "defended";
      // Only a work with a day of the defence is in a term, and not every one.
      const hasDay = stage === "defense_scheduled" || (stage === "defended" && r.next() < 0.8);
      const term = hasDay && terms.length > 0 && r.next() < 0.8 ? r.pick(terms) : null;
      works.push({ year, type: r.pick(types), stage, term });
    }
    courses.set(year, [r.int(0, 9), r.int(0, 12)]);
  }
  return { works, courses };
}

/** Twelve master theses in 2026/2027 and two bachelor theses in 2025/2026. */
function smallYearFaculty(): Faculty {
  const winter = { name: "Zimski rok", startsOn: "2027-02-01" };
  const works: Work[] = [
    ...Array.from({ length: 5 }, () => w("2026/2027", "master_thesis", "none", null)),
    ...Array.from({ length: 5 }, () =>
      w("2026/2027", "master_thesis", "defense_scheduled", winter),
    ),
    ...Array.from({ length: 2 }, () => w("2026/2027", "master_thesis", "defense_scheduled", null)),
    ...Array.from({ length: 2 }, () =>
      w("2025/2026", "bachelor_thesis", "defense_scheduled", null),
    ),
  ];
  return {
    works,
    courses: new Map([
      ["2026/2027", [4, 9]],
      ["2025/2026", [6, 0]],
    ]),
  };
}
function w(year: string, type: string, stage: Stage, term: Term | null): Work {
  return { year, type, stage, term };
}

// --- The server over a scripted database -------------------------------------

async function serve(rows: object[] | Error, reportWorkUnits?: number) {
  await running?.close();
  const withActor: WithActor = (token, run) => {
    expect(token).toBe(TOKEN);
    return run({
      async query<Row>() {
        if (rows instanceof Error) throw rows;
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createThesisOverviewRoutesFor({ withActor }, reportWorkUnits),
  });
  const base = `http://127.0.0.1:${running.port}/api/v1/institution/thesis-overview/report`;
  return (year: string | null, csv: boolean) =>
    fetch(`${base}${csv ? "/csv" : ""}${year === null ? "" : `?academicYear=${year}`}`, {
      headers: { cookie: COOKIE },
    });
}
type Get = Awaited<ReturnType<typeof serve>>;

type Shown = number | "<5" | null;
type Report = {
  minimumGroup: unknown;
  academicYears: ({ academicYear: string } & Record<YearColumn, Shown>)[];
  workTypes: ({ workType: string } & Record<TypeColumn, Shown>)[];
  stages: { stage: string; works: Shown }[];
  examTerms: ({ name: string; startsOn: string } & Record<TermColumn, Shown>)[];
};

/** G6: only a 200 with a JSON body is a report; anything else fails here. */
async function readReport(get: Get, year: string | null): Promise<Report> {
  const response = await get(year, false);
  const text = await response.text();
  if (response.status !== 200) throw new Error(`no report (${response.status}): ${text}`);
  expect(response.headers.get("content-type")).toMatch(/^application\/json/u);
  return JSON.parse(text) as Report;
}

/** G6 for the CSV: only a 200 with text/csv is a report. */
async function readCsv(get: Get, year: string | null): Promise<string> {
  const response = await get(year, true);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (response.status !== 200) throw new Error(`no CSV report (${response.status})`);
  expect(response.headers.get("content-type")).toMatch(/^text\/csv/u);
  expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  return bytes.subarray(3).toString("utf8");
}

// --- G1: the threshold --------------------------------------------------------

function expectThreshold(report: Report, truth: Truth): void {
  expect(report.minimumGroup).toBe(5);
  const cells: [string, Shown, number][] = [];
  const nonEmpty = (counts: Record<string, number>) => Object.values(counts).some((n) => n > 0);
  const groups = (shown: string[], known: Map<string, Record<string, number>>, label: string) =>
    expect(shown.sort(), label).toEqual(
      [...known]
        .filter(([, counts]) => nonEmpty(counts))
        .map(([key]) => key)
        .sort(),
    );

  groups(
    report.academicYears.map((r) => r.academicYear),
    truth.years,
    "academic years",
  );
  for (const row of report.academicYears) {
    const known = truth.years.get(row.academicYear) as Record<YearColumn, number>;
    for (const column of Object.keys(known) as YearColumn[])
      cells.push([`year ${row.academicYear} ${column}`, row[column], known[column]]);
  }
  groups(
    report.workTypes.map((r) => r.workType),
    truth.types,
    "kinds of work",
  );
  for (const row of report.workTypes) {
    const known = truth.types.get(row.workType) as Record<TypeColumn, number>;
    for (const column of Object.keys(known) as TypeColumn[])
      cells.push([`type ${row.workType} ${column}`, row[column], known[column]]);
  }
  groups(
    report.stages.map((r) => r.stage),
    new Map([...truth.stages].map(([key, works]) => [key, { works }])),
    "stages",
  );
  for (const row of report.stages)
    cells.push([`stage ${row.stage}`, row.works, truth.stages.get(row.stage) ?? 0]);
  groups(
    report.examTerms.map((r) => termId(r.name, r.startsOn)),
    truth.terms,
    "exam terms",
  );
  for (const row of report.examTerms) {
    const known = truth.terms.get(termId(row.name, row.startsOn)) as Record<TermColumn, number>;
    for (const column of ["works", "defended"] as const)
      cells.push([`term ${row.name} ${row.startsOn} ${column}`, row[column], known[column]]);
  }

  for (const [label, shown, known] of cells) {
    if (known <= 4) expect(shown, label).toBe("<5");
    // G2: a hidden count stands for a group of at least five.
    else if (shown !== null) expect(shown, label).toBe(known);
    expect(typeof shown === "number" && shown < 5, `${label} shows ${String(shown)}`).toBe(false);
  }
}

// --- G2: an independent attack ------------------------------------------------

// The relations come from the contract and the database, built here from the
// answers: a year is the sum of its kinds of work and of its stages; handed in
// is every stage but "none"; defended is the stage "defended"; the answer for
// all years is the sum of the answers for each year; defended <= handed in <=
// works; a group that is not shown has no work; a shown kind, stage or term has
// at least one work; only a work with a day of the defence is in a term, and
// only the stages defense_scheduled and defended have one (the CHECK in
// 20261216120000_thesis_forms_consent.sql), so a term's works that are not
// defended are scheduled ones. A "<5" is 0 to 4, a hidden count 5 or more.
const CEILING = 1000;
const ATTACK_BUDGET = 200_000;

type Constraint = {
  terms: [number, number][];
  equal: boolean; // sum = 0, else sum <= 0
};

class Attack {
  readonly lo: number[] = [];
  readonly hi: number[] = [];
  readonly truth: number[] = [];
  readonly labels: string[] = [];
  readonly small: number[] = [];
  readonly constraints: Constraint[] = [];

  cell(label: string, shown: Shown | undefined, floor: number, truth: number): number {
    const at = this.lo.length;
    const [lo, hi] =
      shown === undefined
        ? [0, 0]
        : shown === null
          ? [5, CEILING]
          : shown === "<5"
            ? [floor, 4]
            : [shown, shown];
    this.lo.push(lo);
    this.hi.push(hi);
    this.truth.push(truth);
    this.labels.push(label);
    if (shown === "<5" && truth >= 1) this.small.push(at);
    return at;
  }

  private relate(equal: boolean, plus: number[], minus: number[]): void {
    const terms = new Map<number, number>();
    for (const at of plus) terms.set(at, (terms.get(at) ?? 0) + 1);
    for (const at of minus) terms.set(at, (terms.get(at) ?? 0) - 1);
    for (const [at, a] of terms) if (a === 0) terms.delete(at);
    if (terms.size > 0) this.constraints.push({ terms: [...terms], equal });
  }
  equal(a: number[], b: number[]): void {
    this.relate(true, a, b);
  }
  /** sum(a) >= sum(b) */
  atLeast(a: number[], b: number[]): void {
    this.relate(false, b, a);
  }

  /** Narrows the bounds to a fixed point; false when nothing fits. */
  private propagate(lo: number[], hi: number[], budget: { left: number }): boolean {
    for (let changed = true; changed;) {
      changed = false;
      if ((budget.left -= 1) < 0) throw new Error("the attack ran over its budget");
      for (const { terms, equal } of this.constraints) {
        let min = 0;
        let max = 0;
        for (const [at, a] of terms) {
          min += a > 0 ? a * (lo[at] as number) : a * (hi[at] as number);
          max += a > 0 ? a * (hi[at] as number) : a * (lo[at] as number);
        }
        if (min > 0 || (equal && max < 0)) return false;
        for (const [at, a] of terms) {
          const l = lo[at] as number;
          const h = hi[at] as number;
          const restMin = min - (a > 0 ? a * l : a * h);
          const restMax = max - (a > 0 ? a * h : a * l);
          // a * x <= -restMin, and for an equality a * x >= -restMax.
          const up = -restMin;
          const down = equal ? -restMax : -Infinity;
          const nextLo = a > 0 ? Math.ceil(down / a) : Math.ceil(up / a);
          const nextHi = a > 0 ? Math.floor(up / a) : Math.floor(down / a);
          if (nextLo > l) [lo[at], changed] = [nextLo, true];
          if (nextHi < h) [hi[at], changed] = [nextHi, true];
          if ((lo[at] as number) > (hi[at] as number)) return false;
        }
      }
    }
    return true;
  }

  private search(lo: number[], hi: number[], budget: { left: number }): boolean {
    if ((budget.left -= 1) < 0) throw new Error("the attack ran over its budget");
    if (!this.propagate(lo, hi, budget)) return false;
    let pick = -1;
    for (let at = 0; at < lo.length; at += 1) {
      const width = (hi[at] as number) - (lo[at] as number);
      if (width > 0 && (pick < 0 || width < (hi[pick] as number) - (lo[pick] as number))) pick = at;
    }
    if (pick < 0) return true;
    const mid = Math.floor(((lo[pick] as number) + (hi[pick] as number)) / 2);
    for (const [from, to] of [
      [lo[pick] as number, mid],
      [mid + 1, hi[pick] as number],
    ] as const) {
      const l = [...lo];
      const h = [...hi];
      [l[pick], h[pick]] = [from, to];
      if (this.search(l, h, budget)) return true;
    }
    return false;
  }

  /** Whether some answer that fits everything shown gives this cell another value. */
  private ambiguous(at: number): boolean {
    const truth = this.truth[at] as number;
    for (const [from, to] of [
      [-Infinity, truth - 1],
      [truth + 1, Infinity],
    ] as const) {
      const lo = [...this.lo];
      const hi = [...this.hi];
      lo[at] = Math.max(lo[at] as number, from);
      hi[at] = Math.min(hi[at] as number, to);
      if (lo[at] > hi[at]) continue;
      if (this.search(lo, hi, { left: ATTACK_BUDGET })) return true;
    }
    return false;
  }

  /** The labels of the "<5" from 1 to 4 that the shown counts give away. */
  leaks(): string[] {
    // The true counts must fit every relation, or the relations are wrong.
    for (const { terms, equal } of this.constraints) {
      const sum = terms.reduce((s, [at, a]) => s + a * (this.truth[at] as number), 0);
      expect(equal ? sum === 0 : sum <= 0, JSON.stringify(terms)).toBe(true);
    }
    this.truth.forEach((t, at) => {
      expect(t >= (this.lo[at] as number) && t <= (this.hi[at] as number), this.labels[at]).toBe(
        true,
      );
    });
    return this.small.filter((at) => !this.ambiguous(at)).map((at) => this.labels[at] as string);
  }
}

/** Builds the attack from the answer for all years and the answer for each year. */
function attackOf(faculty: Faculty, all: Report, perYear: Map<string, Report>): Attack {
  const attack = new Attack();
  const ALL = "all";
  const scopes = [ALL, ...perYear.keys()];
  const reportOf = (scope: string) => (scope === ALL ? all : (perYear.get(scope) as Report));
  const truthBy = new Map(scopes.map((s) => [s, truthOf(faculty, s === ALL ? null : s)]));
  const truthIn = (scope: string) => truthBy.get(scope) as Truth;
  const termIds = new Set(
    scopes.flatMap((s) => reportOf(s).examTerms.map((r) => termId(r.name, r.startsOn))),
  );

  // The rows of the years are the same in every answer (G4); one cell each.
  const yearCells = new Map<string, Record<YearColumn, number>>();
  for (const row of all.academicYears) {
    const known = truthIn(ALL).years.get(row.academicYear) as Record<YearColumn, number>;
    const cells = {} as Record<YearColumn, number>;
    for (const column of [
      "works",
      "submitted",
      "defended",
      "courses",
      "activeAssignments",
    ] as const)
      cells[column] = attack.cell(
        `year ${row.academicYear} ${column}`,
        row[column],
        0,
        known[column],
      );
    yearCells.set(row.academicYear, cells);
  }

  type Cells = {
    types: Map<string, Record<TypeColumn, number>>;
    stages: Map<string, number>;
    terms: Map<string, Record<TermColumn, number>>;
  };
  const cellsBy = new Map<string, Cells>();
  for (const scope of scopes) {
    const report = reportOf(scope);
    const truth = truthIn(scope);
    const types = new Map<string, Record<TypeColumn, number>>();
    for (const type of TYPES) {
      const row = report.workTypes.find((r) => r.workType === type);
      const known = truth.types.get(type) ?? { works: 0, submitted: 0, defended: 0 };
      const cells = {} as Record<TypeColumn, number>;
      for (const column of ["works", "submitted", "defended"] as const)
        cells[column] = attack.cell(
          `${scope} type ${type} ${column}`,
          row?.[column],
          column === "works" ? 1 : 0,
          known[column],
        );
      types.set(type, cells);
    }
    const stages = new Map<string, number>();
    for (const stage of STAGES) {
      const row = report.stages.find((r) => r.stage === stage);
      stages.set(
        stage,
        attack.cell(`${scope} stage ${stage}`, row?.works, 1, truth.stages.get(stage) ?? 0),
      );
    }
    const terms = new Map<string, Record<TermColumn, number>>();
    for (const id of termIds) {
      const row = report.examTerms.find((r) => termId(r.name, r.startsOn) === id);
      const known = truth.terms.get(id) ?? { works: 0, defended: 0 };
      terms.set(id, {
        works: attack.cell(`${scope} term ${id} works`, row?.works, 1, known.works),
        defended: attack.cell(`${scope} term ${id} defended`, row?.defended, 0, known.defended),
      });
    }
    cellsBy.set(scope, { types, stages, terms });

    const years = [...yearCells].filter(([year]) => scope === ALL || year === scope);
    const ys = (column: YearColumn) => years.map(([, cells]) => cells[column]);
    const ts = (column: TypeColumn) => [...types.values()].map((cells) => cells[column]);
    const stage = (key: Stage) => stages.get(key) as number;
    attack.equal(ys("works"), ts("works"));
    attack.equal(ys("submitted"), ts("submitted"));
    attack.equal(ys("defended"), ts("defended"));
    attack.equal(ys("works"), [...stages.values()]);
    attack.equal(ys("submitted"), STAGES.filter((s) => s !== "none").map(stage));
    attack.equal(ys("defended"), [stage("defended")]);
    for (const [, cells] of years) {
      attack.atLeast([cells.works], [cells.submitted]);
      attack.atLeast([cells.submitted], [cells.defended]);
    }
    for (const cells of types.values()) {
      attack.atLeast([cells.works], [cells.submitted]);
      attack.atLeast([cells.submitted], [cells.defended]);
    }
    const ew = [...terms.values()].map((cells) => cells.works);
    const ed = [...terms.values()].map((cells) => cells.defended);
    for (const cells of terms.values()) attack.atLeast([cells.works], [cells.defended]);
    attack.atLeast([stage("defense_scheduled"), ...ed], ew);
    attack.atLeast([stage("defended")], ed);
  }

  // The answer for all years is the sum of the answers for each year.
  const whole = cellsBy.get(ALL) as Cells;
  const parts = [...perYear.keys()].map((year) => cellsBy.get(year) as Cells);
  for (const type of TYPES)
    for (const column of ["works", "submitted", "defended"] as const)
      attack.equal(
        [whole.types.get(type)?.[column] as number],
        parts.map((p) => p.types.get(type)?.[column] as number),
      );
  for (const stage of STAGES)
    attack.equal(
      [whole.stages.get(stage) as number],
      parts.map((p) => p.stages.get(stage) as number),
    );
  for (const id of termIds)
    for (const column of ["works", "defended"] as const)
      attack.equal(
        [whole.terms.get(id)?.[column] as number],
        parts.map((p) => p.terms.get(id)?.[column] as number),
      );
  return attack;
}

// --- G3: the CSV against the JSON ---------------------------------------------

/** Parses the CSV here: ";" between cells, CRLF line ends, no quoted cell in these faculties. */
function csvRows(text: string): Record<string, string>[] {
  expect(text.endsWith("\r\n")).toBe(true);
  expect(text).not.toContain('"');
  const lines = text.slice(0, -2).split("\r\n");
  expect(lines.every((l) => !l.includes("\n") && !l.includes("\r"))).toBe(true);
  const [header, ...rest] = lines.map((l) => l.split(";"));
  return rest.map((cells) => {
    expect(cells).toHaveLength((header as string[]).length);
    return Object.fromEntries((header as string[]).map((name, i) => [name, cells[i] as string]));
  });
}

const csvCell = (shown: Shown | undefined) =>
  shown === undefined ? "" : shown === null ? "x" : String(shown);

function expectCsvSameAsJson(text: string, report: Report): void {
  const rows = csvRows(text);
  const expected: Record<string, string>[] = [];
  const COLUMNS = ["works", "submitted", "defended", "courses", "activeAssignments"];
  const row = (dimension: string, group: string, startsOn: string, counts: object) => {
    const cells: Record<string, string> = { dimension, group, startsOn };
    for (const column of COLUMNS)
      cells[column] = csvCell((counts as Record<string, Shown | undefined>)[column]);
    expected.push(cells);
  };
  for (const r of report.academicYears) row("academicYear", r.academicYear, "", r);
  for (const r of report.workTypes) row("workType", r.workType, "", r);
  for (const r of report.stages) row("stage", r.stage, "", { works: r.works });
  for (const r of report.examTerms)
    row("examTerm", r.name, r.startsOn, { works: r.works, defended: r.defended });
  const key = (r: Record<string, string>) => `${r.dimension}|${r.group}|${r.startsOn}`;
  expect(rows.map(key)).toEqual(expected.map(key));
  expect(rows).toEqual(expected);
}

// --- The faculties under the boundary ----------------------------------------

async function checkFaculty(faculty: Faculty) {
  const get = await serve(rowsOf(faculty));
  const all = await readReport(get, null);
  expectThreshold(all, truthOf(faculty, null));
  expectCsvSameAsJson(await readCsv(get, null), all);
  const perYear = new Map<string, Report>();
  for (const row of all.academicYears) {
    const year = row.academicYear;
    const one = await readReport(get, year);
    expectThreshold(one, truthOf(faculty, year));
    expectCsvSameAsJson(await readCsv(get, year), one);
    // G4: the same row of the year in both answers.
    expect(one.academicYears).toEqual([row]);
    perYear.set(year, one);
  }
  // G4: a group of all years that only one year has is that year's own count.
  for (const [year, one] of perYear) {
    const alone = (others: (r: Report) => string[], id: string) =>
      [...perYear].every(([y, r]) => y === year || !others(r).includes(id));
    for (const r of one.workTypes)
      if (alone((x) => x.workTypes.map((t) => t.workType), r.workType))
        expect(all.workTypes.find((t) => t.workType === r.workType)).toEqual(r);
    for (const r of one.stages)
      if (alone((x) => x.stages.map((s) => s.stage), r.stage))
        expect(all.stages.find((s) => s.stage === r.stage)).toEqual(r);
  }
  const attack = attackOf(faculty, all, perYear);
  expect(attack.leaks()).toEqual([]);
  return { all, perYear, checked: attack.small.length };
}

describe("the privacy boundary of the dean's report", () => {
  it("hides a small year that the sum over all years would give away (G1 to G4)", async () => {
    const faculty = smallYearFaculty();
    const { all, perYear } = await checkFaculty(faculty);
    // G2: the hidden count is null in JSON and "x" in CSV, not left out.
    const hidden = [all, ...perYear.values()].flatMap((r) =>
      [...r.academicYears, ...r.workTypes, ...r.stages, ...r.examTerms].flatMap((row) =>
        Object.values(row).filter((v) => v === null),
      ),
    );
    expect(hidden.length).toBeGreaterThan(0);
    const get = await serve(rowsOf(faculty));
    const csv = csvRows(await readCsv(get, null));
    expect(csv.some((row) => Object.values(row).includes("x"))).toBe(true);
    expect(csv.every((row) => Object.values(row).every((v) => !/^[1-4]$/u.test(v)))).toBe(true);
  });

  it("holds over invented faculties of one to three years (G1 to G4)", async () => {
    let checked = 0;
    for (let seed = 1; seed <= 16; seed += 1) {
      const result = await checkFaculty(facultyOf(seed));
      checked += result.checked;
    }
    // The attack must have had work to do, or the test proves nothing.
    expect(checked).toBeGreaterThan(20);
  });

  it("the attack itself finds a small group that subtraction gives away", () => {
    // Without the hiding the 9 over all years minus 7 gives the 2 of one year.
    const faculty = smallYearFaculty();
    const shown = (n: number): Shown => (n <= 4 ? "<5" : n);
    const reportOf = (only: string | null): Report => {
      const truth = truthOf(faculty, only);
      return {
        minimumGroup: 5,
        academicYears: [...truth.years].map(([academicYear, c]) => ({
          academicYear,
          works: shown(c.works),
          submitted: shown(c.submitted),
          defended: shown(c.defended),
          courses: shown(c.courses),
          activeAssignments: shown(c.activeAssignments),
        })),
        workTypes: [...truth.types].map(([workType, c]) => ({
          workType,
          works: shown(c.works),
          submitted: shown(c.submitted),
          defended: shown(c.defended),
        })),
        stages: [...truth.stages].map(([stage, n]) => ({ stage, works: shown(n) })),
        examTerms: [...truth.terms].map(([id, c]) => ({
          name: id.split("|")[0] as string,
          startsOn: id.split("|")[1] as string,
          works: shown(c.works),
          defended: shown(c.defended),
        })),
      };
    };
    const perYear = new Map(
      ["2026/2027", "2025/2026"].map((year) => [year, reportOf(year)] as const),
    );
    expect(attackOf(faculty, reportOf(null), perYear).leaks()).toContain(
      "2025/2026 stage defense_scheduled",
    );
  });
});

describe("a 503 is no report", () => {
  const REPORT_WORDS = /academicYear|workType|examTerm|minimumGroup|<5|dimension/u;

  async function expectNoReport(get: Get, year: string | null) {
    const json = await get(year, false);
    expect(json.status).toBe(503);
    const body = (await json.json()) as Record<string, unknown>;
    expect(body.error).toBe("unavailable");
    expect(JSON.stringify(body)).not.toMatch(REPORT_WORDS);
    const csv = await get(year, true);
    expect(csv.status).toBe(503);
    expect(csv.headers.get("content-type")).not.toMatch(/csv/u);
    const bytes = Buffer.from(await csv.arrayBuffer());
    expect([...bytes.subarray(0, 3)]).not.toEqual([0xef, 0xbb, 0xbf]);
    expect(bytes.toString("utf8")).not.toMatch(REPORT_WORDS);
    expect(bytes.toString("utf8")).not.toContain(";");
  }

  it("a report over its budget is 503 with no counts, for all years and for one (G5)", async () => {
    const get = await serve(rowsOf(smallYearFaculty()), 1);
    await expectNoReport(get, null);
    await expectNoReport(get, "2026/2027");
  });

  it("a failing database is 503 with no counts (G5)", async () => {
    const get = await serve(new Error("down"));
    await expectNoReport(get, null);
  });

  it("the checks of the boundary refuse a 503 instead of passing it (G6)", async () => {
    const get = await serve(rowsOf(smallYearFaculty()), 1);
    await expect(readReport(get, null)).rejects.toThrow(/no report \(503\)/u);
    await expect(readCsv(get, null)).rejects.toThrow(/no CSV report \(503\)/u);
    await expect(checkFaculty(smallYearFaculty()).then(() => "passed")).resolves.toBe("passed");
  });
});
