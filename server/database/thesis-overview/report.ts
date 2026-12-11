// NF-A-IZVJESCE-DEKANAT-SRV: the report for the dean's office, only through
// app.read_thesis_report of 20261222180000_thesis_report.sql. The RPC returns
// raw counts per academic year and group, for every year of the faculty; here
// the counts below five are hidden ("<5") together with the counts that would
// let a reader work them out by subtraction (null, see disclosure.ts), and the
// asked slice is cut out. The hiding is decided once over every slice a reader
// can ask for (each year and all years together), so comparing two answers
// gives nothing back either. A group with no count at all is left out. Nothing
// names a person.
import {
  disclosureMemo,
  exposedCells,
  protectSmallCounts,
  type Relation,
  type WorkBudget,
  workBudget,
} from "./disclosure.ts";

const MIN_GROUP = 5;
const SMALL = "<5";
export type ReportCount = number | typeof SMALL | null;

/** A count as a lone number shows: the number from five up, else "<5". */
export function reportCount(n: number): ReportCount {
  return n >= MIN_GROUP ? n : SMALL;
}

export type ReportRow = {
  academicYear: string;
  dimension: string;
  groupKey: string;
  groupStart: string | null;
  works: number;
  submitted: number;
  defended: number;
  courses: number;
  activeAssignments: number;
};

const ALL = "*";
const YEAR_COLUMNS = ["works", "submitted", "defended", "courses", "activeAssignments"] as const;
const TYPE_COLUMNS = ["works", "submitted", "defended"] as const;
const TERM_COLUMNS = ["works", "defended"] as const;

const nonEmpty = (row: ReportRow) =>
  row.works + row.submitted + row.defended + row.courses + row.activeAssignments > 0;

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** A total order over rows: year, dimension, group key, group start. */
function compareRows(a: ReportRow, b: ReportRow): number {
  return (
    compareText(a.academicYear, b.academicYear) ||
    compareText(a.dimension, b.dimension) ||
    compareText(a.groupKey, b.groupKey) ||
    compareText(a.groupStart ?? "", b.groupStart ?? "")
  );
}

/** The cells of every slice, the relations between them, and what each shows. */
function buildCube(rows: readonly ReportRow[]) {
  const values: number[] = [];
  const index = new Map<string, number>();
  // A group of all years that only one year has is that year's own cell.
  const alias = new Map<string, string>();
  const cell = (asked: string, value: number) => {
    const key = alias.get(asked) ?? asked;
    const known = index.get(key);
    if (known !== undefined) return known;
    index.set(key, values.length);
    values.push(value);
    return values.length - 1;
  };
  const relations: Relation[] = [];
  const relate = (kind: Relation["kind"], plus: number[], minus: number[]) => {
    const terms = new Map<number, number>();
    for (const c of plus) terms.set(c, (terms.get(c) ?? 0) + 1);
    for (const c of minus) terms.set(c, (terms.get(c) ?? 0) - 1);
    for (const [c, v] of terms) if (v === 0) terms.delete(c);
    if (terms.size > 0) relations.push({ kind, terms });
  };

  // The order of the rows decides the index of every cell, and the hiding of
  // equal counts depends on the index; the database gives no order to rely on
  // (and the RPC orders only as a second guard), so the rows are put in one
  // fixed order first: the same rows in any order give the same hiding.
  const kept = rows.filter(nonEmpty).sort(compareRows);
  const years = [
    ...new Set(kept.filter((r) => r.dimension === "academic_year").map((r) => r.academicYear)),
  ];
  const yearRow = new Map(
    kept.filter((r) => r.dimension === "academic_year").map((r) => [r.academicYear, r]),
  );
  // Rows of type, stage and term per slice: each year, and all years summed.
  const groupsOf = (dimension: string) => {
    const slices = new Map<string, Map<string, ReportRow>>();
    for (const row of kept.filter((r) => r.dimension === dimension)) {
      const groupId = `${row.groupKey}\u0000${row.groupStart ?? ""}`;
      for (const slice of [row.academicYear, ALL]) {
        const bySlice = slices.get(slice) ?? new Map<string, ReportRow>();
        slices.set(slice, bySlice);
        const sum = bySlice.get(groupId);
        bySlice.set(
          groupId,
          sum === undefined
            ? { ...row, academicYear: slice }
            : {
                ...sum,
                works: sum.works + row.works,
                submitted: sum.submitted + row.submitted,
                defended: sum.defended + row.defended,
              },
        );
      }
    }
    return slices;
  };
  const types = groupsOf("work_type");
  const stages = groupsOf("stage");
  const terms = groupsOf("exam_term");
  for (const [dimension, slicesOf, columns] of [
    ["T", types, TYPE_COLUMNS],
    ["S", stages, ["works"]],
    ["E", terms, TERM_COLUMNS],
  ] as const) {
    for (const id of slicesOf.get(ALL)?.keys() ?? []) {
      const only = years.filter((y) => slicesOf.get(y)?.has(id));
      if (only.length !== 1) continue;
      for (const column of columns)
        alias.set(
          `${dimension}\u0000${ALL}\u0000${id}\u0000${column}`,
          `${dimension}\u0000${only[0]}\u0000${id}\u0000${column}`,
        );
    }
  }

  const yearCell = (year: string, column: (typeof YEAR_COLUMNS)[number]) =>
    cell(`Y\u0000${year}\u0000${column}`, yearRow.get(year)?.[column] ?? 0);
  for (const year of years) for (const column of YEAR_COLUMNS) yearCell(year, column);
  const groupCell = (
    dimension: string,
    slice: string,
    groupId: string,
    column: string,
    value: number,
  ) => cell(`${dimension}\u0000${slice}\u0000${groupId}\u0000${column}`, value);

  const slices = [...years, ALL];
  for (const slice of slices) {
    const inSlice = slice === ALL ? years : years.filter((y) => y === slice);
    const ys = (column: (typeof YEAR_COLUMNS)[number]) => inSlice.map((y) => yearCell(y, column));
    const typeRows = [...(types.get(slice) ?? new Map<string, ReportRow>())];
    const stageRows = [...(stages.get(slice) ?? new Map<string, ReportRow>())];
    const termRows = [...(terms.get(slice) ?? new Map<string, ReportRow>())];
    const typeCells = (column: (typeof TYPE_COLUMNS)[number]) =>
      typeRows.map(([id, row]) => groupCell("T", slice, id, column, row[column]));
    const stageCell = ([id, row]: [string, ReportRow]) =>
      groupCell("S", slice, id, "works", row.works);
    const termCells = (column: (typeof TERM_COLUMNS)[number]) =>
      termRows.map(([id, row]) => groupCell("E", slice, id, column, row[column]));
    // Every work is of one kind and in one stage.
    for (const column of TYPE_COLUMNS) relate("eq", typeCells(column), ys(column));
    relate("eq", stageRows.map(stageCell), ys("works"));
    relate(
      "eq",
      stageRows.filter(([, r]) => r.groupKey !== "none").map(stageCell),
      ys("submitted"),
    );
    relate(
      "eq",
      stageRows.filter(([, r]) => r.groupKey === "defended").map(stageCell),
      ys("defended"),
    );
    // Defended works were handed in, handed-in works are works; a term holds
    // only some of the works.
    for (const y of inSlice) {
      relate("ge", [yearCell(y, "works")], [yearCell(y, "submitted")]);
      relate("ge", [yearCell(y, "submitted")], [yearCell(y, "defended")]);
    }
    const tw = typeCells("works");
    const tsub = typeCells("submitted");
    const tdef = typeCells("defended");
    tw.forEach((w, i) => {
      relate("ge", [w], [tsub[i] as number]);
      relate("ge", [tsub[i] as number], [tdef[i] as number]);
    });
    const ew = termCells("works");
    const ed = termCells("defended");
    ew.forEach((w, i) => relate("ge", [w], [ed[i] as number]));
    relate("ge", ys("works"), ew);
    relate("ge", ys("defended"), ed);
    // Only a work with a day of the defence is in a term (the stages
    // defense_scheduled and defended have one, no other stage does), so the
    // works of the terms that are not defended are scheduled ones, and the
    // defended ones of the terms are among the defended. A stage with no row
    // has no work.
    const stageOf = (key: string) => {
      const found = stageRows.find(([, r]) => r.groupKey === key);
      return found === undefined ? [] : [stageCell(found)];
    };
    relate("ge", [...stageOf("defense_scheduled"), ...ed], ew);
    relate("ge", stageOf("defended"), ed);
    relate("ge", [...stageOf("defense_scheduled"), ...stageOf("defended")], ew);
  }
  // All years together are the sum of each year.
  for (const [dimension, slicesOf, columns] of [
    ["T", types, TYPE_COLUMNS],
    ["S", stages, ["works"]],
    ["E", terms, TERM_COLUMNS],
  ] as const) {
    for (const [id, row] of slicesOf.get(ALL) ?? []) {
      for (const column of columns) {
        const parts = years.flatMap((y) => {
          const part = slicesOf.get(y)?.get(id);
          return part === undefined ? [] : [groupCell(dimension, y, id, column, part[column])];
        });
        relate("eq", [groupCell(dimension, ALL, id, column, row[column])], parts);
      }
    }
  }
  return { values, index, alias, relations, years, types, stages, terms };
}

/**
 * What the hiding is decided on, for the tests of the hiding: the counts, the
 * relations a reader knows between them, the floors, and which counts are hidden.
 */
export function disclosureModel(rows: readonly ReportRow[]) {
  const cube = buildCube(rows);
  const floors = floorsOf(cube.index);
  return {
    values: cube.values,
    relations: cube.relations,
    floors,
    hidden: protectSmallCounts(cube.values, cube.relations, MIN_GROUP, floors),
  };
}

/** The row of a kind, stage or term is there only when it has a work: its works are at least 1. */
function floorsOf(index: ReadonlyMap<string, number>): Map<number, number> {
  const floors = new Map<number, number>();
  for (const [key, at] of index) if (/^[TSE]\u0000.*\u0000works$/u.test(key)) floors.set(at, 1);
  return floors;
}

export type ThesisReport = ReturnType<typeof shapeReport>;

/**
 * The asked slice of the report, as the contract has it: one academic year,
 * or all years (null). Counts below five are "<5", the counts hidden to
 * protect them are null.
 */
export function shapeReport(
  rows: readonly ReportRow[],
  academicYear: string | null = null,
  work: WorkBudget = workBudget(),
) {
  const cube = buildCube(rows);
  const floors = floorsOf(cube.index);
  // One budget for the whole report: past it, DisclosureBudgetExceeded is
  // thrown and no report is sent (503), never one cut short.
  const memo = disclosureMemo();
  const hidden = protectSmallCounts(cube.values, cube.relations, MIN_GROUP, floors, memo, work);
  // Last check: no count from 1 to 4 may be left that the shown ones determine.
  // If the cover failed, send no report (the route answers 503) rather than one
  // from which a small group can be worked out.
  for (const at of exposedCells(cube.values, hidden, cube.relations, floors, undefined, memo, work))
    if (hidden.get(at) === "small" && (cube.values[at] as number) > 0)
      throw new Error("thesis report: a small count cannot be hidden");
  const show = (key: string): ReportCount => {
    const at = cube.index.get(cube.alias.get(key) ?? key);
    if (at === undefined) return SMALL;
    const kind = hidden.get(at);
    return kind === "small" ? SMALL : kind === "complement" ? null : (cube.values[at] as number);
  };
  const slice = academicYear ?? ALL;
  const years = academicYear === null ? cube.years : cube.years.filter((y) => y === academicYear);
  const byKey = (a: ReportRow, b: ReportRow) =>
    a.groupKey < b.groupKey ? -1 : a.groupKey > b.groupKey ? 1 : 0;
  const rowsOf = (slices: Map<string, Map<string, ReportRow>>) => [
    ...(slices.get(slice) ?? new Map<string, ReportRow>()),
  ];
  const key = (dimension: string, id: string, column: string) =>
    `${dimension}\u0000${slice}\u0000${id}\u0000${column}`;
  return {
    minimumGroup: MIN_GROUP as 5,
    academicYears: [...years]
      .sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))
      .map((year) => ({
        academicYear: year,
        works: show(`Y\u0000${year}\u0000works`),
        submitted: show(`Y\u0000${year}\u0000submitted`),
        defended: show(`Y\u0000${year}\u0000defended`),
        courses: show(`Y\u0000${year}\u0000courses`),
        activeAssignments: show(`Y\u0000${year}\u0000activeAssignments`),
      })),
    workTypes: rowsOf(cube.types)
      .sort(([, a], [, b]) => byKey(a, b))
      .map(([id, row]) => ({
        workType: row.groupKey,
        works: show(key("T", id, "works")),
        submitted: show(key("T", id, "submitted")),
        defended: show(key("T", id, "defended")),
      })),
    stages: rowsOf(cube.stages)
      .sort(([, a], [, b]) => byKey(a, b))
      .map(([id, row]) => ({ stage: row.groupKey, works: show(key("S", id, "works")) })),
    examTerms: rowsOf(cube.terms)
      .sort(([, a], [, b]) =>
        `${a.groupStart}|${a.groupKey}`.localeCompare(`${b.groupStart}|${b.groupKey}`),
      )
      .map(([id, row]) => ({
        name: row.groupKey,
        startsOn: row.groupStart ?? "",
        works: show(key("E", id, "works")),
        defended: show(key("E", id, "defended")),
      })),
  };
}
