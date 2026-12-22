import { expect, it } from "vitest";

import {
  disclosureModel,
  reportCount,
  shapeReport,
  shapeReportAndTotals,
  type ReportCount,
  type ReportRow,
  type ThesisReport,
} from "./index.ts";
import { DisclosureBudgetExceeded, REPORT_WORK_BUDGET, workBudget } from "./disclosure.ts";

// NF-A-IZVJESCE-DEKANAT-SRV: small groups are hidden, empty groups are left
// out, and no small group comes back by subtraction (presuda srv#1454, nalaz 1).
const raw = (
  academicYear: string,
  dimension: string,
  groupKey: string,
  extra: Partial<ReportRow> = {},
): ReportRow => ({
  academicYear,
  dimension,
  groupKey,
  groupStart: null,
  works: 0,
  submitted: 0,
  defended: 0,
  courses: 0,
  activeAssignments: 0,
  ...extra,
});

it.each([
  [0, "<5"],
  [1, "<5"],
  [4, "<5"],
  [5, 5],
  [6, 6],
  [1000, 1000],
])("a count of %i is shown as %s", (n, shown) => {
  expect(reportCount(n)).toBe(shown);
});

it("an empty database gives a valid, empty report", () => {
  expect(shapeReport([])).toEqual({
    minimumGroup: 5,
    academicYears: [],
    workTypes: [],
    stages: [],
    examTerms: [],
  });
});

// The reviewer's example: 40 works in 2026/2027, 20 bachelor, 17 master and
// 3 doctoral theses. Every sum of the report holds.
const Y = "2026/2027";
const example: ReportRow[] = [
  raw(Y, "academic_year", Y, {
    works: 40,
    submitted: 30,
    defended: 12,
    courses: 8,
    activeAssignments: 6,
  }),
  raw(Y, "work_type", "bachelor_thesis", { works: 20, submitted: 15, defended: 6 }),
  raw(Y, "work_type", "master_thesis", { works: 17, submitted: 12, defended: 5 }),
  raw(Y, "work_type", "doctoral_thesis", { works: 3, submitted: 3, defended: 1 }),
  raw(Y, "stage", "none", { works: 10 }),
  raw(Y, "stage", "submitted_to_office", { works: 10, submitted: 10 }),
  raw(Y, "stage", "defense_scheduled", { works: 8, submitted: 8 }),
  raw(Y, "stage", "defended", { works: 12, submitted: 12, defended: 12 }),
  raw(Y, "exam_term", "Zimski rok", { groupStart: "2027-02-01", works: 14, defended: 12 }),
];

type Shown = number | "<5" | null;

/**
 * A reader's attack, written apart from the code under test: every sum the
 * report promises (a year is the sum of its kinds of work and of its stages,
 * handed in is every stage but "none", all years are the sum of each year),
 * then plain Gaussian elimination in floating point over the hidden cells.
 * Returns the hidden cells it can compute, with their values.
 */
function attack(reports: ThesisReport[]): Map<string, number> {
  const known = new Map<string, number>();
  const unknown = new Set<string>();
  const sums: Map<string, number>[] = [];
  const add = (key: string, value: Shown) => {
    if (typeof value === "number") known.set(key, value);
    else unknown.add(key);
    return key;
  };
  const sum = (plus: string[], minus: string[]) => {
    const row = new Map<string, number>();
    for (const k of plus) row.set(k, (row.get(k) ?? 0) + 1);
    for (const k of minus) row.set(k, (row.get(k) ?? 0) - 1);
    sums.push(row);
  };
  const perGroup = new Map<string, string[]>();
  reports.forEach((report, n) => {
    const slice =
      report.academicYears.length === 1 ? report.academicYears[0]!.academicYear : `all${n}`;
    const years = report.academicYears.map((y) => ({
      works: add(`Y ${y.academicYear} works`, y.works),
      submitted: add(`Y ${y.academicYear} submitted`, y.submitted),
      defended: add(`Y ${y.academicYear} defended`, y.defended),
    }));
    for (const column of ["works", "submitted", "defended"] as const) {
      const types = report.workTypes.map((t) => {
        const key = add(`T ${slice} ${t.workType} ${column}`, t[column]);
        if (slice.startsWith("all")) perGroup.set(`T ${t.workType} ${column}`, [key]);
        return key;
      });
      sum(
        types,
        years.map((y) => y[column]),
      );
    }
    const stages = report.stages.map((s) => ({
      stage: s.stage,
      key: add(`S ${slice} ${s.stage}`, s.works),
    }));
    for (const s of stages) if (slice.startsWith("all")) perGroup.set(`S ${s.stage}`, [s.key]);
    sum(
      stages.map((s) => s.key),
      years.map((y) => y.works),
    );
    sum(
      stages.filter((s) => s.stage !== "none").map((s) => s.key),
      years.map((y) => y.submitted),
    );
    sum(
      stages.filter((s) => s.stage === "defended").map((s) => s.key),
      years.map((y) => y.defended),
    );
  });
  // All years are the sum of each year.
  for (const [group, [total]] of perGroup) {
    const [dimension, ...rest] = group.split(" ");
    const parts = [...known.keys(), ...unknown].filter((k) => {
      const [d, slice, ...r] = k.split(" ");
      return d === dimension && !slice!.startsWith("all") && r.join(" ") === rest.join(" ");
    });
    if (parts.length > 0) sum([total!], [...new Set(parts)]);
  }
  // Move the known cells to the right-hand side, eliminate over the unknowns.
  const cols = [...unknown];
  const matrix = sums.map((row) => {
    let rhs = 0;
    const line = cols.map((c) => row.get(c) ?? 0);
    for (const [k, v] of row) if (known.has(k)) rhs -= v * known.get(k)!;
    return [...line, rhs];
  });
  let r = 0;
  const pivotOf: number[] = [];
  for (let c = 0; c < cols.length && r < matrix.length; c += 1) {
    const p = matrix.findIndex((line, i) => i >= r && Math.abs(line[c]!) > 1e-9);
    if (p === -1) continue;
    [matrix[r], matrix[p]] = [matrix[p]!, matrix[r]!];
    const pv = matrix[r]![c]!;
    matrix[r] = matrix[r]!.map((v) => v / pv);
    matrix.forEach((line, i) => {
      if (i === r || Math.abs(line[c]!) < 1e-9) return;
      const f = line[c]!;
      matrix[i] = line.map((v, j) => v - f * matrix[r]![j]!);
    });
    pivotOf[r] = c;
    r += 1;
  }
  const solved = new Map<string, number>();
  for (let i = 0; i < r; i += 1) {
    const line = matrix[i]!;
    const others = cols.filter((_, j) => j !== pivotOf[i] && Math.abs(line[j]!) > 1e-9);
    if (others.length === 0) solved.set(cols[pivotOf[i]!]!, Math.round(line[cols.length]!));
  }
  return solved;
}

/** Hidden small groups (1 to 4) the attack computes; zeros name nobody. */
const leaks = (reports: ThesisReport[]) =>
  [...attack(reports)].filter(([, value]) => value >= 1 && value <= 4);

it("before the fix, subtraction gave the doctoral theses back", () => {
  // The old shape: each count alone, "<5" below five.
  const naive = {
    minimumGroup: 5 as const,
    academicYears: [
      { academicYear: Y, works: 40, submitted: 30, defended: 12, courses: 8, activeAssignments: 6 },
    ],
    workTypes: [
      { workType: "bachelor_thesis", works: 20, submitted: 15, defended: 6 },
      {
        workType: "doctoral_thesis",
        works: "<5" as const,
        submitted: "<5" as const,
        defended: "<5" as const,
      },
      { workType: "master_thesis", works: 17, submitted: 12, defended: 5 },
    ],
    stages: [],
    examTerms: [],
  };
  expect(new Map(leaks([naive]))).toEqual(
    new Map([
      [`T ${Y} doctoral_thesis works`, 3],
      [`T ${Y} doctoral_thesis submitted`, 3],
      [`T ${Y} doctoral_thesis defended`, 1],
    ]),
  );
});

it("hides the doctoral theses and one more kind, so no small count can be worked out", () => {
  const report = shapeReport(example, Y);
  expect(report.academicYears).toEqual([
    { academicYear: Y, works: 40, submitted: 30, defended: 12, courses: 8, activeAssignments: 6 },
  ]);
  expect(report.workTypes).toEqual([
    { workType: "bachelor_thesis", works: 20, submitted: 15, defended: 6 },
    { workType: "doctoral_thesis", works: "<5", submitted: "<5", defended: "<5" },
    { workType: "master_thesis", works: null, submitted: null, defended: null },
  ]);
  expect(leaks([report])).toEqual([]);
  expect(leaks([report, shapeReport(example, null)])).toEqual([]);
});

it("a small stage is covered within the stages and in what is handed in", () => {
  const rows = [
    raw(Y, "academic_year", Y, { works: 30, submitted: 22, defended: 9 }),
    raw(Y, "work_type", "master_thesis", { works: 30, submitted: 22, defended: 9 }),
    raw(Y, "stage", "none", { works: 8 }),
    raw(Y, "stage", "submitted_to_office", { works: 10, submitted: 10 }),
    raw(Y, "stage", "defense_scheduled", { works: 3, submitted: 3 }),
    raw(Y, "stage", "defended", { works: 9, submitted: 9, defended: 9 }),
  ];
  const report = shapeReport(rows, Y);
  expect(report.stages.find((s) => s.stage === "defense_scheduled")?.works).toBe("<5");
  expect(report.stages.filter((s) => s.works === null)).toHaveLength(1);
  expect(leaks([report])).toEqual([]);
});

it("comparing all years with each year gives back no small count", () => {
  // Doctoral theses: 7 over all years, 5 in 2026/2027, so 2 in 2025/2026.
  const rows = [
    ...example,
    raw("2025/2026", "academic_year", "2025/2026", { works: 12, submitted: 12, defended: 12 }),
    raw("2025/2026", "work_type", "bachelor_thesis", { works: 10, submitted: 10, defended: 10 }),
    raw("2025/2026", "work_type", "doctoral_thesis", { works: 2, submitted: 2, defended: 2 }),
    raw("2025/2026", "stage", "defended", { works: 12, submitted: 12, defended: 12 }),
  ].map((row) =>
    row.academicYear === Y && row.groupKey === "doctoral_thesis"
      ? { ...row, works: 5, submitted: 5, defended: 5 }
      : row.academicYear === Y && row.groupKey === "bachelor_thesis"
        ? { ...row, works: 18, submitted: 13, defended: 2 }
        : row,
  );
  const all = shapeReport(rows, null);
  const each = [shapeReport(rows, Y), shapeReport(rows, "2025/2026")];
  expect(all.academicYears.map((y) => y.academicYear)).toEqual([Y, "2025/2026"]);
  expect(each[1]!.workTypes.find((t) => t.workType === "doctoral_thesis")?.works).toBe("<5");
  expect(leaks([all, ...each])).toEqual([]);
  expect(leaks([all, each[0]!])).toEqual([]);
});

it("hides each count below five, keeps the others, newest year first", () => {
  const report = shapeReport(
    [
      raw("2025/2026", "academic_year", "2025/2026", { courses: 5 }),
      raw(Y, "academic_year", Y, { works: 0, courses: 3, activeAssignments: 8 }),
      raw(Y, "exam_term", "Zimski rok", { groupStart: "2027-02-01" }),
    ],
    null,
  );
  expect(report.academicYears).toEqual([
    {
      academicYear: Y,
      works: "<5",
      submitted: "<5",
      defended: "<5",
      courses: "<5",
      activeAssignments: 8,
    },
    {
      academicYear: "2025/2026",
      works: "<5",
      submitted: "<5",
      defended: "<5",
      courses: 5,
      activeAssignments: "<5",
    },
  ]);
  // A group with no count at all is left out.
  expect(report.examTerms).toEqual([]);
  expect(shapeReport(example, "2025/2026").academicYears).toEqual([]);
});

/** Invented faculties: random works in years, kinds, stages and terms, every sum true. */
function inventedRows(seed: number, nYears: number, perYear: number, nTerms = 3): ReportRow[] {
  let state = seed;
  const next = () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
  const kinds = ["bachelor_thesis", "master_thesis", "specialist_thesis", "doctoral_thesis"];
  const steps = ["none", "submitted_to_office", "defense_scheduled", "defended"];
  const rows: ReportRow[] = [];
  for (let y = 0; y < nYears; y += 1) {
    const year = `${2020 + y}/${2021 + y}`;
    const n = 1 + Math.floor(next() * perYear);
    const works = Array.from({ length: n }, () => {
      const kind = kinds[Math.floor(next() ** 2 * 4)] as string;
      const step = steps[Math.floor(next() * 4)] as string;
      const term = next() < 0.5 ? -1 : Math.floor(next() * nTerms);
      // Only a work with a day of the defence is in a term.
      const dated = step === "defense_scheduled" || step === "defended";
      return { kind, step, term: dated ? term : -1 };
    });
    const counts = (group: typeof works) => ({
      works: group.length,
      submitted: group.filter((w) => w.step !== "none").length,
      defended: group.filter((w) => w.step === "defended").length,
    });
    rows.push(
      raw(year, "academic_year", year, { ...counts(works), courses: Math.floor(next() * 9) }),
    );
    for (const kind of kinds) {
      const group = works.filter((w) => w.kind === kind);
      if (group.length > 0) rows.push(raw(year, "work_type", kind, counts(group)));
    }
    for (const step of steps) {
      const group = works.filter((w) => w.step === step);
      if (group.length > 0) rows.push(raw(year, "stage", step, counts(group)));
    }
    for (let term = 0; term < nTerms; term += 1) {
      const group = works.filter((w) => w.term === term);
      if (group.length > 0)
        rows.push(
          raw(year, "exam_term", `Rok ${term}`, {
            ...counts(group),
            groupStart: `2027-${String(term + 1).padStart(2, "0")}-01`,
          }),
        );
    }
  }
  return rows;
}

it.each([1, 2, 3, 4, 5, 6, 7, 8])(
  "no small count of invented faculty %i can be worked out",
  (seed) => {
    const rows = inventedRows(seed, 1 + (seed % 2), 20);
    const years = [...new Set(rows.map((r) => r.academicYear))];
    const answers = [shapeReport(rows, null), ...years.map((y) => shapeReport(rows, y))];
    expect(leaks(answers)).toEqual([]);
    // The exhaustive attack on the whole faculty: nothing is skipped.
    expect(attackExhaustive(rows)).toEqual([]);
  },
  60_000,
);

// The reviewer's second finding (presuda srv#1454, c.7608529055): a row of a
// kind, stage or term exists only when the group has a work, so the reader
// knows a "<5" there is from 1 to 4. A year of 7 works with 5 undergraduate, 1
// graduate and 1 doctoral thesis gave back both single works: 7 - 5 = 2, each
// of the two is at least 1, so each is exactly 1.
it("a small count of a group row is at least 1, so 7 - 5 does not give two single works back", () => {
  const year = "2026/2027";
  const report = shapeReport([
    raw(year, "academic_year", year, { works: 7, submitted: 0 }),
    raw(year, "work_type", "undergraduate", { works: 5 }),
    raw(year, "work_type", "graduate", { works: 1 }),
    raw(year, "work_type", "doctoral", { works: 1 }),
    raw(year, "stage", "none", { works: 7 }),
  ]);
  const small = report.workTypes.filter((t) => t.works === "<5");
  // Either one of the two small kinds is covered, or the number they share is hidden.
  expect(small.length === 2 && report.academicYears[0]?.works !== null).toBe(false);
  expect(
    report.workTypes.filter((t) => t.works === null || t.works === "<5").length,
  ).toBeGreaterThanOrEqual(3);
});

/**
 * An attack apart from the code under test: a plain search over every
 * hidden count (a "<5" is from its floor to 4, a count hidden to protect
 * another is 5 to the sum of all counts), against every relation the report
 * gives a reader (the model of the hiding itself: the sums, "at least" and
 * the terms). Nothing is skipped. Returns the "<5" cells above zero that have
 * one possible value only.
 */
function attackExhaustive(rows: ReportRow[]): number[] {
  const { values, relations, floors, hidden } = disclosureModel(rows);
  const cap = values.reduce((n, v) => n + v, 0);
  const lo = values.map((v, c) =>
    hidden.get(c) === undefined ? v : hidden.get(c) === "small" ? (floors.get(c) ?? 0) : 5,
  );
  const hi = values.map((v, c) =>
    hidden.get(c) === undefined ? v : hidden.get(c) === "small" ? 4 : cap,
  );
  const free = [...hidden.keys()];
  const smalls = free.filter((c) => hidden.get(c) === "small");
  const seen = new Map<number, Set<number>>(smalls.map((c) => [c, new Set([values[c] as number])]));
  // One search for a solution with cell `target` fixed to `want`.
  // A search that runs past its nodes is counted as having found a solution
  // (the attack then claims nothing), so only proofs of a single value count.
  let nodes = 0;
  const OUT = Symbol("out");
  const search = (assigned: Map<number, number>): Map<number, number> | undefined => {
    nodes += 1;
    if (nodes > 20_000) throw OUT;
    const bounds = (c: number): [number, number] => {
      const v = assigned.get(c);
      return v === undefined ? [lo[c] as number, hi[c] as number] : [v, v];
    };
    for (const r of relations) {
      let min = 0;
      let max = 0;
      let open = -1;
      let openCount = 0;
      for (const [c, k] of r.terms) {
        const [a, b] = bounds(c);
        min += k > 0 ? k * a : k * b;
        max += k > 0 ? k * b : k * a;
        if (a !== b) {
          open = c;
          openCount += 1;
        }
      }
      if (max < 0 || (r.kind === "eq" && min > 0)) return undefined;
      if (r.kind === "eq" && openCount === 1) {
        const k = r.terms.get(open) as number;
        const rest = [...r.terms].reduce(
          (n, [c, kk]) => (c === open ? n : n + kk * bounds(c)[0]),
          0,
        );
        if (rest % k !== 0) return undefined;
        const v = -rest / k;
        if (v < (lo[open] as number) || v > (hi[open] as number)) return undefined;
        return search(new Map(assigned).set(open, v));
      }
    }
    const next = free.find((c) => !assigned.has(c) && (lo[c] as number) < (hi[c] as number));
    if (next === undefined) return new Map(assigned);
    // Small cells are tried value by value; a large range is cut in two halves.
    const [a, b] = bounds(next);
    const values2 = b - a <= 4 ? Array.from({ length: b - a + 1 }, (_, i) => a + i) : null;
    if (values2 !== null) {
      for (const v of values2) {
        const found = search(new Map(assigned).set(next, v));
        if (found !== undefined) return found;
      }
      return undefined;
    }
    for (const v of [a, a + 1, a + 2, b - 1, b, Math.floor((a + b) / 2)]) {
      const found = search(new Map(assigned).set(next, v));
      if (found !== undefined) return found;
    }
    return undefined;
  };
  for (const c of smalls) {
    for (let v = lo[c] as number; v <= (hi[c] as number); v += 1) {
      if (seen.get(c)?.has(v)) continue;
      nodes = 0;
      let found: Map<number, number> | undefined;
      try {
        found = search(new Map([[c, v]]));
      } catch (error) {
        if (error !== OUT) throw error;
        seen.get(c)?.add(v);
        continue;
      }
      if (found === undefined) continue;
      for (const [other, set] of seen) set.add(found.get(other) ?? (values[other] as number));
    }
  }
  return smalls.filter((c) => (values[c] as number) > 0 && seen.get(c)?.size === 1);
}

it("the exhaustive attack finds no single value for any small count", () => {
  const year = "2026/2027";
  const examples: ReportRow[][] = [
    [
      raw(year, "academic_year", year, { works: 7 }),
      raw(year, "work_type", "undergraduate", { works: 5 }),
      raw(year, "work_type", "graduate", { works: 1 }),
      raw(year, "work_type", "doctoral", { works: 1 }),
      raw(year, "stage", "none", { works: 7 }),
    ],
    [
      raw(year, "academic_year", year, { works: 8 }),
      raw(year, "work_type", "undergraduate", { works: 5 }),
      raw(year, "work_type", "graduate", { works: 2 }),
      raw(year, "work_type", "doctoral", { works: 1 }),
      raw(year, "stage", "none", { works: 5 }),
      raw(year, "stage", "defense_scheduled", { works: 2 }),
      raw(year, "stage", "defended", { works: 1 }),
    ],
  ];
  for (const rows of examples) expect(attackExhaustive(rows)).toEqual([]);
});

// The reviewer's third review (c.7608849670), nalaz 1: bounds that follow only
// from several relations together. 2025/2026: graduate and doctoral each with
// 7 handed in, undergraduate 15 works, 25 handed in in the year.
it("bounds from several relations together do not pin a small count", () => {
  const y = "2025/2026";
  const rows = [
    raw(y, "academic_year", y, { works: 29, submitted: 25 }),
    raw(y, "work_type", "undergraduate", { works: 15, submitted: 11 }),
    raw(y, "work_type", "graduate", { works: 7, submitted: 7 }),
    raw(y, "work_type", "doctoral", { works: 7, submitted: 7 }),
    raw(y, "stage", "none", { works: 4 }),
    raw(y, "stage", "submitted_to_office", { works: 25, submitted: 25 }),
  ];
  expect(attackExhaustive(rows)).toEqual([]);
});

// nalaz 2: a work in an exam term has a day of the defence, and only the stages
// defense_scheduled and defended have one. 19 works (none 10, defense_scheduled
// 4, defended 5), one term of 9 works and 5 defended: 9 - 5 = 4 scheduled.
it("an exam term does not pin the stage defense_scheduled", () => {
  const y = "2026/2027";
  const rows = [
    raw(y, "academic_year", y, { works: 19, submitted: 9, defended: 5 }),
    raw(y, "work_type", "undergraduate", { works: 19, submitted: 9, defended: 5 }),
    raw(y, "stage", "none", { works: 10 }),
    raw(y, "stage", "defense_scheduled", { works: 4, submitted: 4 }),
    raw(y, "stage", "defended", { works: 5, submitted: 5, defended: 5 }),
    raw(y, "exam_term", "Zimski rok", { groupStart: "2027-02-01", works: 9, defended: 5 }),
  ];
  expect(attackExhaustive(rows)).toEqual([]);
});

// The review thread at report.ts:233 (presuda c.7609631319, t. 3): the search
// is synchronous and, measured before this fix, an invented faculty of three
// years of up to 20 works took about 50 s and one of ten years did not end in
// ten minutes, holding the event loop all that time. Now one report has one
// budget of work; past it the report is refused whole (the route answers 503).
it("a report over its budget is refused whole, never cut short", () => {
  const rows = inventedRows(3, 2, 20);
  const work = workBudget(1_000);
  expect(() => shapeReport(rows, null, work)).toThrow(DisclosureBudgetExceeded);
  // The same faculty within the default budget is a whole report.
  expect(shapeReport(rows, null).academicYears).toHaveLength(2);
});

it("ten years of up to 200 works and 50 exam terms end within the budget, as a report or a refusal", () => {
  const rows = Array.from({ length: 10 }, (_, y) =>
    inventedRows(100 + y, 1, 20, 5).map((row) => {
      const year = `${2010 + y}/${2011 + y}`;
      return {
        ...row,
        academicYear: year,
        groupKey: row.dimension === "academic_year" ? year : row.groupKey,
      };
    }),
  ).flat();
  expect(new Set(rows.map((r) => r.academicYear)).size).toBe(10);
  const work = workBudget();
  const started = performance.now();
  let report: ThesisReport | undefined;
  try {
    report = shapeReport(rows, null, work);
  } catch (error) {
    expect(error).toBeInstanceOf(DisclosureBudgetExceeded);
  }
  const elapsed = performance.now() - started;
  // The work spent never runs past the budget by more than one relation.
  expect(REPORT_WORK_BUDGET - work.left).toBeLessThanOrEqual(REPORT_WORK_BUDGET + 1_000);
  // About a second or two of work; the bound is loose for slow CI machines.
  expect(elapsed).toBeLessThan(15_000);
  if (report !== undefined) expect(leaks([report])).toEqual([]);
}, 60_000);

it("a large faculty with few small groups is a whole report, well within the budget", () => {
  const rows = inventedRows(7, 10, 300, 5);
  const work = workBudget();
  const report = shapeReport(rows, null, work);
  expect(report.academicYears).toHaveLength(10);
  expect(work.left).toBeGreaterThan(REPORT_WORK_BUDGET / 2);
});

// Presuda srv#1454 (P1): equal counts must be hidden the same way whatever
// order the database gives the rows in.
it("hides the same cells for every order of the rows", () => {
  const rows: ReportRow[] = [];
  for (const year of ["2025/2026", "2026/2027"]) {
    rows.push(
      raw(year, "academic_year", year, { works: 12, submitted: 9, defended: 6, courses: 3 }),
    );
    for (const [kind, works] of [
      ["essay", 3],
      ["report", 3],
      ["thesis", 3],
      ["seminar", 3],
    ] as const)
      rows.push(raw(year, "work_type", kind, { works, submitted: 2, defended: 1 }));
    rows.push(raw(year, "stage", "none", { works: 3 }));
    rows.push(raw(year, "stage", "submitted", { works: 3 }));
    rows.push(raw(year, "stage", "defended", { works: 6 }));
    rows.push(
      raw(year, "exam_term", "June", {
        groupStart: `${year.slice(0, 4)}-06-01`,
        works: 3,
        defended: 3,
      }),
      raw(year, "exam_term", "July", {
        groupStart: `${year.slice(0, 4)}-07-01`,
        works: 3,
        defended: 3,
      }),
    );
  }
  const expected = JSON.stringify(shapeReport(rows, null));
  const expectedModel = JSON.stringify([...disclosureModel(rows).hidden].sort());
  // A fixed pseudo-random shuffle (no clock, no Math.random).
  let seed = 7;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
  for (let round = 0; round < 25; round += 1) {
    const shuffled = [...rows];
    for (let i = shuffled.length - 1; i > 0; i -= 1) {
      const j = next() % (i + 1);
      [shuffled[i], shuffled[j]] = [shuffled[j] as ReportRow, shuffled[i] as ReportRow];
    }
    expect(JSON.stringify(shapeReport(shuffled, null))).toBe(expected);
    expect(JSON.stringify([...disclosureModel(shuffled).hidden].sort())).toBe(expectedModel);
  }
  expect(shapeReport([...rows].reverse(), "2026/2027")).toEqual(shapeReport(rows, "2026/2027"));
});

// SRV-IZVJESCA-USTANOVE-DODATAK (Studio II): the report narrowed by study
// programme, and its totals. The hiding is decided once over every year, every
// programme and every total, so a filtered answer, the unfiltered one and the
// totals compared give no "<5" back.
const of = (programme: string | null, row: ReportRow): ReportRow => ({ ...row, programme });
const programmeRows = (): ReportRow[] => [
  of("graduate", raw(Y, "academic_year", Y, { works: 20, submitted: 12, defended: 6 })),
  of("undergraduate", raw(Y, "academic_year", Y, { works: 3, submitted: 1 })),
  of(null, raw(Y, "academic_year", Y, { courses: 7, activeAssignments: 9 })),
  of("graduate", raw(Y, "work_type", "master_thesis", { works: 20, submitted: 12, defended: 6 })),
  of("undergraduate", raw(Y, "work_type", "bachelor_thesis", { works: 3, submitted: 1 })),
  of("graduate", raw(Y, "stage", "none", { works: 8 })),
  of("graduate", raw(Y, "stage", "submitted_to_office", { works: 6, submitted: 6 })),
  of("graduate", raw(Y, "stage", "defended", { works: 6, submitted: 6, defended: 6 })),
  of("undergraduate", raw(Y, "stage", "none", { works: 2 })),
  of("undergraduate", raw(Y, "stage", "submitted_to_office", { works: 1, submitted: 1 })),
];
const narrowed = (rows: ReportRow[], academicYear: string | null, programme: string | null) =>
  shapeReportAndTotals(rows, { academicYear, programme });

it("a programme below five is <5, and neither the other programme nor all of them give it back", () => {
  const rows = programmeRows();
  const all = narrowed(rows, null, null);
  const graduate = narrowed(rows, null, "graduate");
  const undergraduate = narrowed(rows, null, "undergraduate");
  for (const column of ["works", "submitted"] as const) {
    expect(undergraduate.report.academicYears[0]?.[column]).toBe("<5");
    expect(undergraduate.totals[column]).toBe("<5");
    // all = graduate + undergraduate: one of the two numbers must be hidden.
    const shown = [
      graduate.report.academicYears[0]?.[column],
      all.report.academicYears[0]?.[column],
    ];
    expect(shown.every((value) => typeof value === "number")).toBe(false);
    const totals = [graduate.totals[column], all.totals[column]];
    expect(totals.every((value) => typeof value === "number")).toBe(false);
  }
  // The same in the kinds of work: all master theses are graduate ones here,
  // and the bachelor theses are only undergraduate.
  expect(undergraduate.report.workTypes).toEqual([
    { workType: "bachelor_thesis", works: "<5", submitted: "<5", defended: "<5" },
  ]);
  expect(attackExhaustive(rows)).toEqual([]);
});

it("an independent attack on every answer by programme finds no small count", () => {
  const rows = programmeRows();
  const answers = [null, "graduate", "undergraduate", "integrated", "unknown"].map((p) =>
    narrowed(rows, Y, p),
  );
  // The reader knows: all programmes are the sum of each, per column of the
  // year and per kind and stage.
  const cells = (pick: (a: (typeof answers)[number]) => ReportCount | undefined) =>
    answers.map((a) => pick(a));
  const groups: ((a: (typeof answers)[number]) => ReportCount | undefined)[] = [
    (a) => a.report.academicYears[0]?.works,
    (a) => a.report.academicYears[0]?.submitted,
    (a) => a.report.academicYears[0]?.defended,
    (a) => a.totals.works,
    ...["master_thesis", "bachelor_thesis"].flatMap((kind) =>
      (["works", "submitted", "defended"] as const).map(
        (column) => (a: (typeof answers)[number]) =>
          a.report.workTypes.find((t) => t.workType === kind)?.[column],
      ),
    ),
    ...["none", "submitted_to_office", "defended"].map(
      (stage) => (a: (typeof answers)[number]) =>
        a.report.stages.find((s) => s.stage === stage)?.works,
    ),
  ];
  for (const pick of groups) {
    // A part that is not in the answer has no work: 0.
    const [total, ...parts] = cells(pick).map((v) => (v === undefined ? 0 : v));
    const hidden = [total, ...parts].filter((v) => typeof v !== "number");
    // With exactly one cell not shown, the sum gives it back: it must not be a small one.
    if (hidden.length !== 1 || hidden[0] !== "<5") continue;
    const shownParts = parts.filter((v): v is number => typeof v === "number");
    const sumOfParts = shownParts.reduce((a, b) => a + b, 0);
    const solved = typeof total === "number" ? total - sumOfParts : sumOfParts;
    expect(solved >= 1 && solved <= 4).toBe(false);
  }
});

it("courses and active assignments are of the faculty in every programme", () => {
  const rows = programmeRows();
  const all = narrowed(rows, Y, null).report.academicYears[0];
  const graduate = narrowed(rows, Y, "graduate").report.academicYears[0];
  expect(all?.courses).toBe(7);
  expect(graduate?.courses).toBe(all?.courses);
  expect(graduate?.activeAssignments).toBe(all?.activeAssignments);
});

it("a programme with no work has no kind, stage or term, and its works are <5", () => {
  const { report, totals } = narrowed(programmeRows(), null, "integrated");
  expect(report.workTypes).toEqual([]);
  expect(report.stages).toEqual([]);
  expect(report.examTerms).toEqual([]);
  expect(report.academicYears).toEqual([
    {
      academicYear: Y,
      works: "<5",
      submitted: "<5",
      defended: "<5",
      courses: 7,
      activeAssignments: 9,
    },
  ]);
  expect(totals).toMatchObject({ studyProgramme: "integrated", works: "<5", courses: 7 });
});

it("the rows of one programme give the report the rows without a programme gave", () => {
  const before = shapeReport(example);
  expect(
    narrowed(
      example.map((row) => of("graduate", row)),
      null,
      null,
    ).report,
  ).toEqual(before);
  expect(
    narrowed(
      example.map((row) => of("graduate", row)),
      null,
      "graduate",
    ).report,
  ).toEqual(before);
});

it("the totals of all years hide a year below five and the other year together", () => {
  const rows = [
    raw("2025/2026", "academic_year", "2025/2026", { works: 3 }),
    raw("2025/2026", "work_type", "master_thesis", { works: 3 }),
    raw("2025/2026", "stage", "none", { works: 3 }),
    raw(Y, "academic_year", Y, { works: 10 }),
    raw(Y, "work_type", "master_thesis", { works: 10 }),
    raw(Y, "stage", "none", { works: 10 }),
  ];
  const { report, totals } = narrowed(rows, null, null);
  expect(report.academicYears.map((y) => y.works)).toContain("<5");
  // 13 - 10 would give the 3 of 2025/2026 back.
  const tenShown = report.academicYears.some((y) => y.works === 10);
  expect(tenShown && totals.works === 13).toBe(false);
  expect(totals.academicYear).toBeNull();
  expect(narrowed(rows, Y, null).totals.works).toEqual(
    narrowed(rows, Y, null).report.academicYears[0]?.works,
  );
  expect(attackExhaustive(rows)).toEqual([]);
});
