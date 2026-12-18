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
  type DisclosureMemo,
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
  /**
   * SRV-IZVJESCA-USTANOVE-DODATAK: the study programme of the works of the row
   * (app.read_thesis_report_filtered); null on the row of a year that carries
   * only the courses and the active assignments, which are of no programme.
   * Absent is one programme for every work (the rows of app.read_thesis_report).
   */
  programme?: string | null;
  dimension: string;
  groupKey: string;
  groupStart: string | null;
  works: number;
  submitted: number;
  defended: number;
  courses: number;
  activeAssignments: number;
};

/** What a reader narrows the report to; null is every year or every programme. */
export type ReportFilter = {
  readonly academicYear: string | null;
  readonly programme: string | null;
};

const ALL = "*";
const UNKNOWN = "unknown";
const YEAR_COLUMNS = ["works", "submitted", "defended", "courses", "activeAssignments"] as const;
type YearColumn = (typeof YEAR_COLUMNS)[number];
const WORK_COLUMNS = ["works", "submitted", "defended"] as const;
const COURSE_COLUMNS = ["courses", "activeAssignments"] as const;
const TYPE_COLUMNS = WORK_COLUMNS;
const TERM_COLUMNS = ["works", "defended"] as const;
type GroupColumn = (typeof WORK_COLUMNS)[number];
const DIMENSIONS = [
  ["T", "work_type", TYPE_COLUMNS],
  ["S", "stage", ["works"]],
  ["E", "exam_term", TERM_COLUMNS],
] as const;

const nonEmpty = (row: ReportRow) =>
  row.works + row.submitted + row.defended + row.courses + row.activeAssignments > 0;

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The programme of a row's works: null for a row of the courses only. */
const programmeOf = (row: ReportRow) => (row.programme === undefined ? UNKNOWN : row.programme);

/** A total order over rows: year, dimension, group key, group start, programme. */
function compareRows(a: ReportRow, b: ReportRow): number {
  return (
    compareText(a.academicYear, b.academicYear) ||
    compareText(a.dimension, b.dimension) ||
    compareText(a.groupKey, b.groupKey) ||
    compareText(a.groupStart ?? "", b.groupStart ?? "") ||
    compareText(programmeOf(a) ?? "", programmeOf(b) ?? "")
  );
}

/**
 * The name of a slice a reader can ask for: one year or all (ALL), one
 * programme or all. A slice of all programmes keeps the bare year, as the
 * report had it before the programmes.
 */
const sliceName = (year: string, programme: string) =>
  programme === ALL ? year : `${year}\u0001${programme}`;

/**
 * The cells of every slice, the relations between them, and what each shows.
 * A slice is one academic year or all of them, by one study programme or all
 * of them. A cell is a sum of the finest counts (one year, one programme); two
 * slices that sum the same finest counts share the cell, so a count of all
 * years that only one year has is that year's own cell, and a count of all
 * programmes that only one programme has is that programme's own cell.
 */
function buildCube(rows: readonly ReportRow[]) {
  const values: number[] = [];
  const index = new Map<string, number>();
  const canonOf = new Map<string, string>();
  const floors = new Map<number, number>();
  // The cells the report of all programmes shows (institution.thesis-report.get):
  // a cover is first sought among the others, which only a narrowed answer or
  // the totals show.
  const primary = new Set<number>();
  let inReport = true;
  const cell = (key: string, canon: string, value: number, floor: boolean) => {
    canonOf.set(key, canon);
    const known = index.get(canon);
    if (known !== undefined) {
      if (inReport) primary.add(known);
      return known;
    }
    const at = values.length;
    index.set(canon, at);
    values.push(value);
    if (inReport) primary.add(at);
    // The row of a kind, stage or term is there only when it has a work: its works are at least 1.
    if (floor) floors.set(at, 1);
    return at;
  };
  const relations: Relation[] = [];
  const seen = new Set<string>();
  const relate = (kind: Relation["kind"], plus: number[], minus: number[]) => {
    const terms = new Map<number, number>();
    for (const c of plus) terms.set(c, (terms.get(c) ?? 0) + 1);
    for (const c of minus) terms.set(c, (terms.get(c) ?? 0) - 1);
    for (const [c, v] of terms) if (v === 0) terms.delete(c);
    if (terms.size === 0) return;
    // The same relation twice tells a reader nothing more and costs the search.
    const id = `${kind}:${[...terms].sort(([a], [b]) => a - b).join(";")}`;
    if (seen.has(id)) return;
    seen.add(id);
    relations.push({ kind, terms });
  };

  // The order of the rows decides the index of every cell, and the hiding of
  // equal counts depends on the index; the database gives no order to rely on
  // (and the RPC orders only as a second guard), so the rows are put in one
  // fixed order first: the same rows in any order give the same hiding.
  const kept = rows.filter(nonEmpty).sort(compareRows);
  const yearRows = kept.filter((r) => r.dimension === "academic_year");
  const years = [...new Set(yearRows.map((r) => r.academicYear))];
  const programmes = [
    ...new Set(kept.flatMap((r) => (programmeOf(r) === null ? [] : [programmeOf(r) as string]))),
  ].sort(compareText);
  const finest = (year: string, programme: string) => `${year}\u0002${programme}`;
  const inYears = (year: string) => (year === ALL ? years : years.filter((y) => y === year));
  const inProgrammes = (programme: string) =>
    programme === ALL ? programmes : programmes.filter((p) => p === programme);

  // The finest counts of the works, per year and programme; of the courses, per year.
  const yearWorks = new Map<string, Record<GroupColumn, number>>();
  const yearCourses = new Map<string, Record<(typeof COURSE_COLUMNS)[number], number>>();
  for (const row of yearRows) {
    const courses = yearCourses.get(row.academicYear) ?? { courses: 0, activeAssignments: 0 };
    courses.courses += row.courses;
    courses.activeAssignments += row.activeAssignments;
    yearCourses.set(row.academicYear, courses);
    const programme = programmeOf(row);
    if (programme === null) continue;
    const at = finest(row.academicYear, programme);
    const works = yearWorks.get(at) ?? { works: 0, submitted: 0, defended: 0 };
    for (const column of WORK_COLUMNS) works[column] += row[column];
    yearWorks.set(at, works);
  }
  // The finest counts of each group, and the groups in the order they first appear.
  type Group = { groupKey: string; groupStart: string | null; parts: Map<string, ReportRow> };
  const groups = new Map<string, Map<string, Group>>();
  for (const [, dimension] of DIMENSIONS) groups.set(dimension, new Map());
  for (const row of kept) {
    const ofDimension = groups.get(row.dimension);
    if (ofDimension === undefined) continue;
    const id = `${row.groupKey}\u0000${row.groupStart ?? ""}`;
    const group = ofDimension.get(id) ?? {
      groupKey: row.groupKey,
      groupStart: row.groupStart,
      parts: new Map<string, ReportRow>(),
    };
    ofDimension.set(id, group);
    const at = finest(row.academicYear, programmeOf(row) ?? UNKNOWN);
    const sum = group.parts.get(at);
    group.parts.set(
      at,
      sum === undefined
        ? row
        : {
            ...sum,
            works: sum.works + row.works,
            submitted: sum.submitted + row.submitted,
            defended: sum.defended + row.defended,
          },
    );
  }
  /** The groups of a dimension in a slice: [id, group] in the order they first appear. */
  const groupsIn = (dimension: string, year: string, programme: string) => {
    const parts = new Set(
      inYears(year).flatMap((y) => inProgrammes(programme).map((p) => finest(y, p))),
    );
    return [...(groups.get(dimension) ?? new Map<string, Group>())]
      .map(([id, group]) => {
        const order = kept.findIndex(
          (r) =>
            r.dimension === dimension &&
            `${r.groupKey}\u0000${r.groupStart ?? ""}` === id &&
            parts.has(finest(r.academicYear, programmeOf(r) ?? UNKNOWN)),
        );
        return { id, group, order };
      })
      .filter(({ order }) => order >= 0)
      .sort((a, b) => a.order - b.order)
      .map(({ id, group }) => [id, group] as const);
  };

  const yearCell = (year: string, programme: string, column: YearColumn) => {
    const key = `Y\u0000${sliceName(year, programme)}\u0000${column}`;
    if (column === "courses" || column === "activeAssignments") {
      // A course is of no programme: every programme reads the count of all.
      const ys = inYears(year);
      const value = ys.reduce((sum, y) => sum + (yearCourses.get(y)?.[column] ?? 0), 0);
      return cell(key, `Y\u0000${column}\u0000${ys.join(",")}`, value, false);
    }
    const parts = inYears(year).flatMap((y) =>
      inProgrammes(programme).flatMap((p) => (yearWorks.has(finest(y, p)) ? [finest(y, p)] : [])),
    );
    const value = parts.reduce((sum, at) => sum + (yearWorks.get(at)?.[column] ?? 0), 0);
    const canon =
      parts.length > 0
        ? `Y\u0000${column}\u0000${parts.join(",")}`
        : `Y\u0000${column}\u0000#${sliceName(year, programme)}`;
    return cell(key, canon, value, false);
  };
  const groupCell = (
    dimension: string,
    letter: string,
    year: string,
    programme: string,
    id: string,
    column: GroupColumn,
  ) => {
    const group = groups.get(dimension)?.get(id) as Group;
    const parts = inYears(year).flatMap((y) =>
      inProgrammes(programme).flatMap((p) => (group.parts.has(finest(y, p)) ? [finest(y, p)] : [])),
    );
    const value = parts.reduce((sum, at) => sum + (group.parts.get(at)?.[column] ?? 0), 0);
    return cell(
      `${letter}\u0000${sliceName(year, programme)}\u0000${id}\u0000${column}`,
      `${letter}\u0000${id}\u0000${column}\u0000${parts.join(",")}`,
      value,
      column === "works",
    );
  };

  /** The relations within one slice: every work is of one kind and in one stage. */
  const relateSlice = (slice: string, programme: string) => {
    const inSlice = inYears(slice);
    const ys = (column: GroupColumn) => inSlice.map((y) => yearCell(y, programme, column));
    const typeRows = groupsIn("work_type", slice, programme);
    const stageRows = groupsIn("stage", slice, programme);
    const termRows = groupsIn("exam_term", slice, programme);
    const typeCells = (column: (typeof TYPE_COLUMNS)[number]) =>
      typeRows.map(([id]) => groupCell("work_type", "T", slice, programme, id, column));
    const stageCell = ([id]: readonly [string, Group]) =>
      groupCell("stage", "S", slice, programme, id, "works");
    const termCells = (column: (typeof TERM_COLUMNS)[number]) =>
      termRows.map(([id]) => groupCell("exam_term", "E", slice, programme, id, column));
    for (const column of TYPE_COLUMNS) relate("eq", typeCells(column), ys(column));
    relate("eq", stageRows.map(stageCell), ys("works"));
    relate(
      "eq",
      stageRows.filter(([, g]) => g.groupKey !== "none").map(stageCell),
      ys("submitted"),
    );
    relate(
      "eq",
      stageRows.filter(([, g]) => g.groupKey === "defended").map(stageCell),
      ys("defended"),
    );
    // Defended works were handed in, handed-in works are works; a term holds
    // only some of the works.
    for (const y of inSlice) {
      relate("ge", [yearCell(y, programme, "works")], [yearCell(y, programme, "submitted")]);
      relate("ge", [yearCell(y, programme, "submitted")], [yearCell(y, programme, "defended")]);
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
      const found = stageRows.find(([, g]) => g.groupKey === key);
      return found === undefined ? [] : [stageCell(found)];
    };
    relate("ge", [...stageOf("defense_scheduled"), ...ed], ew);
    relate("ge", stageOf("defended"), ed);
    relate("ge", [...stageOf("defense_scheduled"), ...stageOf("defended")], ew);
  };
  /** All years together are the sum of each year, in every group of the programme. */
  const relateYears = (programme: string) => {
    for (const [letter, dimension, columns] of DIMENSIONS)
      for (const [id] of groupsIn(dimension, ALL, programme))
        for (const column of columns) {
          const parts = years.flatMap((y) =>
            groupsIn(dimension, y, programme).some(([other]) => other === id)
              ? [groupCell(dimension, letter, y, programme, id, column)]
              : [],
          );
          relate("eq", [groupCell(dimension, letter, ALL, programme, id, column)], parts);
        }
  };

  // Every year of all programmes, then all years (the report before the
  // programmes, in the same order of cells).
  for (const year of years) for (const column of YEAR_COLUMNS) yearCell(year, ALL, column);
  for (const slice of [...years, ALL]) relateSlice(slice, ALL);
  relateYears(ALL);
  inReport = false;
  const reportRelations = relations.length;
  // The totals of all years (institution.thesis-report-totals-csv.get).
  for (const column of YEAR_COLUMNS)
    relate(
      "eq",
      [yearCell(ALL, ALL, column)],
      years.map((y) => yearCell(y, ALL, column)),
    );
  // Each programme, in each year and in all years, and its totals; all
  // programmes together are the sum of each programme.
  for (const programme of programmes) {
    for (const slice of [...years, ALL]) relateSlice(slice, programme);
    relateYears(programme);
    for (const column of WORK_COLUMNS)
      relate(
        "eq",
        [yearCell(ALL, programme, column)],
        years.map((y) => yearCell(y, programme, column)),
      );
  }
  for (const slice of [...years, ALL]) {
    for (const column of WORK_COLUMNS)
      relate(
        "eq",
        [yearCell(slice, ALL, column)],
        programmes.map((p) => yearCell(slice, p, column)),
      );
    for (const [letter, dimension, columns] of DIMENSIONS)
      for (const [id] of groupsIn(dimension, slice, ALL))
        for (const column of columns)
          relate(
            "eq",
            [groupCell(dimension, letter, slice, ALL, id, column)],
            programmes.flatMap((p) =>
              groupsIn(dimension, slice, p).some(([other]) => other === id)
                ? [groupCell(dimension, letter, slice, p, id, column)]
                : [],
            ),
          );
  }
  const prefer = new Set(values.flatMap((_, at) => (primary.has(at) ? [] : [at])));
  return { values, index, canonOf, floors, prefer, relations, reportRelations, years, groupsIn };
}

/**
 * What the hiding is decided on, for the tests of the hiding: the counts, the
 * relations a reader knows between them, the floors, and which counts are hidden.
 */
export function disclosureModel(rows: readonly ReportRow[]) {
  const cube = buildCube(rows);
  return {
    values: cube.values,
    relations: cube.relations,
    floors: cube.floors,
    hidden: hide(cube, disclosureMemo(), workBudget()),
  };
}

/**
 * The hiding, in two steps. First over the report of all programmes alone
 * (institution.thesis-report.get), as before the programmes and the totals;
 * then over every relation, with that hiding kept, where a count only a
 * narrowed answer or the totals show is hidden before one of the report. So a
 * filter or a total costs the report itself a count only when nothing else
 * can protect the small one.
 */
function hide(cube: ReturnType<typeof buildCube>, memo: DisclosureMemo, work: WorkBudget) {
  const first = protectSmallCounts(
    cube.values,
    cube.relations.slice(0, cube.reportRelations),
    MIN_GROUP,
    cube.floors,
    disclosureMemo(),
    work,
  );
  return protectSmallCounts(
    cube.values,
    cube.relations,
    MIN_GROUP,
    cube.floors,
    memo,
    work,
    cube.prefer,
    first,
  );
}

export type ThesisReport = ReturnType<typeof shapeReportAndTotals>["report"];
export type ThesisReportTotals = ReturnType<typeof shapeReportAndTotals>["totals"];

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
  return shapeReportAndTotals(rows, { academicYear, programme: null }, work).report;
}

/**
 * The asked slice of the report and its totals: one academic year or all,
 * one study programme or all. The hiding is decided once over every slice a
 * reader can ask for (each year and all years, each programme and all
 * programmes, and their totals), so comparing two answers gives nothing back.
 */
export function shapeReportAndTotals(
  rows: readonly ReportRow[],
  filter: ReportFilter,
  work: WorkBudget = workBudget(),
) {
  const cube = buildCube(rows);
  // One budget for the whole report: past it, DisclosureBudgetExceeded is
  // thrown and no report is sent (503), never one cut short.
  const memo = disclosureMemo();
  const hidden = hide(cube, memo, work);
  // Last check: no count from 1 to 4 may be left that the shown ones determine.
  // If the cover failed, send no report (the route answers 503) rather than one
  // from which a small group can be worked out.
  for (const at of exposedCells(
    cube.values,
    hidden,
    cube.relations,
    cube.floors,
    undefined,
    memo,
    work,
  ))
    if (hidden.get(at) === "small" && (cube.values[at] as number) > 0)
      throw new Error("thesis report: a small count cannot be hidden");
  const show = (key: string): ReportCount => {
    const canon = cube.canonOf.get(key);
    const at = canon === undefined ? undefined : cube.index.get(canon);
    // A count that is in no slice is 0: it is shown as "<5" like every count below five.
    if (at === undefined) return SMALL;
    const kind = hidden.get(at);
    return kind === "small" ? SMALL : kind === "complement" ? null : (cube.values[at] as number);
  };
  const year = filter.academicYear ?? ALL;
  const programme = filter.programme ?? ALL;
  const slice = sliceName(year, programme);
  const years = filter.academicYear === null ? cube.years : cube.years.filter((y) => y === year);
  const yearCount = (y: string, column: YearColumn) =>
    show(
      `Y\u0000${sliceName(y, column === "courses" || column === "activeAssignments" ? ALL : programme)}\u0000${column}`,
    );
  const byKey = (
    [, a]: readonly [string, { groupKey: string }],
    [, b]: readonly [string, { groupKey: string }],
  ) => compareText(a.groupKey, b.groupKey);
  const key = (letter: string, id: string, column: string) =>
    `${letter}\u0000${slice}\u0000${id}\u0000${column}`;
  const report = {
    minimumGroup: MIN_GROUP as 5,
    academicYears: [...years]
      .sort((a, b) => compareText(b, a))
      .map((y) => ({
        academicYear: y,
        works: yearCount(y, "works"),
        submitted: yearCount(y, "submitted"),
        defended: yearCount(y, "defended"),
        courses: yearCount(y, "courses"),
        activeAssignments: yearCount(y, "activeAssignments"),
      })),
    workTypes: cube
      .groupsIn("work_type", year, programme)
      .sort(byKey)
      .map(([id, group]) => ({
        workType: group.groupKey,
        works: show(key("T", id, "works")),
        submitted: show(key("T", id, "submitted")),
        defended: show(key("T", id, "defended")),
      })),
    stages: cube
      .groupsIn("stage", year, programme)
      .sort(byKey)
      .map(([id, group]) => ({ stage: group.groupKey, works: show(key("S", id, "works")) })),
    examTerms: cube
      .groupsIn("exam_term", year, programme)
      .sort(([, a], [, b]) =>
        `${a.groupStart}|${a.groupKey}`.localeCompare(`${b.groupStart}|${b.groupKey}`),
      )
      .map(([id, group]) => ({
        name: group.groupKey,
        startsOn: group.groupStart ?? "",
        works: show(key("E", id, "works")),
        defended: show(key("E", id, "defended")),
      })),
  };
  // A year with no count at all (a week before the year began) has no totals either.
  const totals = {
    academicYear: filter.academicYear,
    studyProgramme: filter.programme,
    works: yearCount(year, "works"),
    submitted: yearCount(year, "submitted"),
    defended: yearCount(year, "defended"),
    courses: yearCount(year, "courses"),
    activeAssignments: yearCount(year, "activeAssignments"),
  };
  return { report, totals };
}
