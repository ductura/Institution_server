// NF-A-IZVJESCE-DEKANAT-SRV: hiding small groups so that subtraction cannot
// bring them back (presuda srv#1454, nalaz 1). A count below five is shown as
// "<5", but the report also carries sums of the same works along several
// dimensions (an academic year is the sum of its kinds of work and of its
// stages; "handed in" is the works minus the stage "none"), and the report of
// every year is the sum of the reports of each year. A hidden count that
// these sums still determine is no longer hidden. So, as statistical offices
// do (complementary suppression), each count below five that the published
// numbers determine forces one more count to be hidden, the smallest one it
// shares a sum with, until no count below five can be worked out.
//
// What a reader can work out is modelled by the reader's own knowledge: a
// published count is its value, "<5" is between 0 and 4, a count hidden only
// to protect another is at least 5, and the sums (equalities) and subsets
// (inequalities) of the report hold. A count is worked out when the equalities
// alone determine it (it is a combination of the published counts) or when
// the bounds pin it to one value. Both are checked with exact integer
// arithmetic; the check is sound for the equalities and for the bounds each
// relation gives, which is what a reader can do by hand or with a spreadsheet.

/** Coefficients over cell indexes: sum(coef * cell) = 0, or >= 0. */
export type Relation = { kind: "eq" | "ge"; terms: ReadonlyMap<number, number> };

export type Hidden = "small" | "complement";

const SMALL_MAX = 4;
/** How many neighbours are tried for one that covers a leak alone. */
const TRIALS = 6;

/** gcd of the absolute values, at least 1. */
function gcdOf(values: Iterable<number>): number {
  let g = 0;
  for (const value of values) {
    let a = Math.abs(value);
    let b = g;
    while (b !== 0) [a, b] = [b, a % b];
    g = a;
  }
  return g === 0 ? 1 : g;
}

function normalise(row: Map<number, number>): Map<number, number> {
  const g = gcdOf(row.values());
  if (g !== 1) for (const [key, value] of row) row.set(key, value / g);
  return row;
}

/**
 * The unknown cells that the equalities alone determine: Gauss-Jordan
 * elimination over the integers on the equalities restricted to the
 * unknowns; a row left with a single unknown fixes it.
 */
export function determinedByEqualities(
  relations: readonly Relation[],
  unknown: ReadonlySet<number>,
): Set<number> {
  const rows: Map<number, number>[] = [];
  for (const relation of relations) {
    if (relation.kind !== "eq") continue;
    const row = new Map<number, number>();
    for (const [cell, coef] of relation.terms)
      if (coef !== 0 && unknown.has(cell)) row.set(cell, coef);
    if (row.size > 0) rows.push(normalise(row));
  }
  const pivots: Map<number, number>[] = [];
  for (let row of rows) {
    for (const pivot of pivots) {
      const [col, pv] = pivot.entries().next().value as [number, number];
      const rv = row.get(col);
      if (rv === undefined) continue;
      row = combine(row, pv, pivot, rv);
    }
    if (row.size === 0) continue;
    const [col, rv] = row.entries().next().value as [number, number];
    for (let i = 0; i < pivots.length; i += 1) {
      const other = pivots[i] as Map<number, number>;
      const ov = other.get(col);
      if (ov === undefined) continue;
      const [ocol] = other.keys();
      const next = combine(other, rv, row, ov);
      // Keep the pivot column first in the map.
      pivots[i] = reorder(next, ocol as number);
    }
    pivots.push(row);
  }
  const determined = new Set<number>();
  for (const pivot of pivots)
    if (pivot.size === 1) determined.add(pivot.keys().next().value as number);
  return determined;
}

/** a * x - b * y, without zeros, divided by the gcd. */
function combine(
  x: Map<number, number>,
  a: number,
  y: Map<number, number>,
  b: number,
): Map<number, number> {
  const out = new Map<number, number>();
  for (const [key, value] of x) out.set(key, value * a);
  for (const [key, value] of y) {
    const next = (out.get(key) ?? 0) - value * b;
    if (next === 0) out.delete(key);
    else out.set(key, next);
  }
  return normalise(out);
}

function reorder(row: Map<number, number>, first: number): Map<number, number> {
  const value = row.get(first);
  if (value === undefined) return row;
  return new Map([[first, value], ...[...row].filter(([key]) => key !== first)]);
}

/**
 * The bounds a reader can derive for every cell from what is shown and from
 * each relation in turn, repeated until nothing changes.
 */
export function deriveBounds(
  values: readonly number[],
  hidden: ReadonlyMap<number, Hidden>,
  relations: readonly Relation[],
  floors: ReadonlyMap<number, number> = new Map(),
): { lo: number[]; hi: number[] } {
  const lo = values.map((value, cell) => {
    const kind = hidden.get(cell);
    // A row of a group exists only when the group has a work, so the reader
    // knows a hidden count of such a row is at least its floor (1), not 0.
    return kind === undefined ? value : kind === "small" ? (floors.get(cell) ?? 0) : SMALL_MAX + 1;
  });
  const hi = values.map((value, cell) => {
    const kind = hidden.get(cell);
    return kind === undefined ? value : kind === "small" ? SMALL_MAX : Number.POSITIVE_INFINITY;
  });
  // Bounds only tighten and are integers, so this ends; the cap guards
  // against a slow walk on inconsistent input.
  for (let round = 0; round < 200; round += 1) {
    let changed = false;
    for (const relation of relations) {
      // The range of the whole sum, with the infinite ends counted apart so
      // that each cell's own part can be taken out again.
      let sumLo = 0;
      let sumHi = 0;
      let infLo = 0;
      let infHi = 0;
      const parts = [...relation.terms].map(([cell, coef]) => {
        const a = coef * (lo[cell] as number);
        const b = coef * (hi[cell] as number);
        const pLo = Math.min(a, b);
        const pHi = Math.max(a, b);
        if (pLo === Number.NEGATIVE_INFINITY) infLo += 1;
        else sumLo += pLo;
        if (pHi === Number.POSITIVE_INFINITY) infHi += 1;
        else sumHi += pHi;
        return { cell, coef, pLo, pHi };
      });
      for (const { cell, coef, pLo, pHi } of parts) {
        if (!hidden.has(cell) || coef === 0) continue;
        const restLo =
          infLo - (pLo === Number.NEGATIVE_INFINITY ? 1 : 0) > 0
            ? Number.NEGATIVE_INFINITY
            : sumLo - (pLo === Number.NEGATIVE_INFINITY ? 0 : pLo);
        const restHi =
          infHi - (pHi === Number.POSITIVE_INFINITY ? 1 : 0) > 0
            ? Number.POSITIVE_INFINITY
            : sumHi - (pHi === Number.POSITIVE_INFINITY ? 0 : pHi);
        // coef * cell = -rest: between -restHi and -restLo ("ge": at least -restHi).
        const minProduct = -restHi;
        const maxProduct = relation.kind === "eq" ? -restLo : Number.POSITIVE_INFINITY;
        let newLo: number;
        let newHi: number;
        if (coef > 0) {
          newLo = Math.ceil(minProduct / coef);
          newHi = Math.floor(maxProduct / coef);
        } else {
          newLo = Math.ceil(maxProduct / coef);
          newHi = Math.floor(minProduct / coef);
        }
        if (Number.isNaN(newLo)) newLo = Number.NEGATIVE_INFINITY;
        if (Number.isNaN(newHi)) newHi = Number.POSITIVE_INFINITY;
        if (newLo > (lo[cell] as number)) {
          lo[cell] = newLo;
          changed = true;
        }
        if (newHi < (hi[cell] as number)) {
          hi[cell] = newHi;
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  return { lo, hi };
}

/** How many search nodes one check may use before it is counted as undecided. */
const NODE_BUDGET = 3_000;

/**
 * The work one report may cost in all, in visits of a term of a relation
 * (what the search spends its time on), shared by every check of the report.
 * The search is synchronous, so this also bounds how long one report holds
 * the event loop (about a second on the CI machines). Measured (presuda
 * srv#1454, nit report.ts:233): without it an invented faculty of three years
 * of 20 works took about 50 s and one of ten years did not end in ten minutes.
 */
export const REPORT_WORK_BUDGET = 40_000_000;

/** The work left for one report; `left` goes down as the search works. */
export type WorkBudget = { left: number };

/**
 * Thrown when a report would cost more than its budget. The report is not
 * sent at all (the route answers 503): a report cut short could show a count
 * that the rest of the check would have hidden.
 */
export class DisclosureBudgetExceeded extends Error {
  constructor() {
    super("thesis report: the check of small counts ran over its budget");
    this.name = "DisclosureBudgetExceeded";
  }
}

export function workBudget(units = REPORT_WORK_BUDGET): WorkBudget {
  return { left: units };
}

function spend(work: WorkBudget, units: number) {
  work.left -= units;
  if (work.left < 0) throw new DisclosureBudgetExceeded();
}

/**
 * What the checks of one report have learnt, kept between the rounds of the
 * cover. Hiding one more count only widens what the reader must allow (a
 * shown count of five or more becomes "at least 5"), so every solution found
 * stays a solution and a count once shown to have two possible values keeps
 * them: both may be reused while cells are only added to the hidden set.
 */
export type DisclosureMemo = {
  /** For each count below five, values it was seen to take in some solution. */
  witnesses: Map<number, Set<number>>;
  /** Counts proven to have two or more possible values. */
  safe: Set<number>;
};

export function disclosureMemo(): DisclosureMemo {
  return { witnesses: new Map(), safe: new Set() };
}

/**
 * Tightens the bounds of every cell with every relation, until nothing
 * changes; false when some cell is left with no value (the relations cannot
 * all hold). Integer bounds, exact.
 */
function propagate(
  lo: number[],
  hi: number[],
  relations: readonly Relation[],
  work: WorkBudget,
): boolean {
  for (let round = 0; round < 10_000; round += 1) {
    let changed = false;
    for (const relation of relations) {
      spend(work, relation.terms.size);
      let sumLo = 0;
      let sumHi = 0;
      for (const [cell, coef] of relation.terms) {
        if (coef > 0) {
          sumLo += coef * (lo[cell] as number);
          sumHi += coef * (hi[cell] as number);
        } else {
          sumLo += coef * (hi[cell] as number);
          sumHi += coef * (lo[cell] as number);
        }
      }
      if (sumHi < 0 || (relation.kind === "eq" && sumLo > 0)) return false;
      for (const [cell, coef] of relation.terms) {
        const l = lo[cell] as number;
        const h = hi[cell] as number;
        const restLo = sumLo - (coef > 0 ? coef * l : coef * h);
        const restHi = sumHi - (coef > 0 ? coef * h : coef * l);
        // coef * cell >= -restHi, and for an equality also <= -restLo.
        let newLo = l;
        let newHi = h;
        if (coef > 0) {
          newLo = Math.max(l, Math.ceil(-restHi / coef));
          if (relation.kind === "eq") newHi = Math.min(h, Math.floor(-restLo / coef));
        } else {
          newHi = Math.min(h, Math.floor(-restHi / coef));
          if (relation.kind === "eq") newLo = Math.max(l, Math.ceil(-restLo / coef));
        }
        if (newLo > newHi) return false;
        if (newLo !== l || newHi !== h) {
          lo[cell] = newLo;
          hi[cell] = newHi;
          changed = true;
        }
      }
    }
    if (!changed) return true;
  }
  return true;
}

/**
 * Whether the relations have an integer solution inside the bounds: true,
 * false, or undefined when the search ran out of its budget. Exact search:
 * propagate, then split the widest-unfixed cell in two.
 */
function solvable(
  lo: number[],
  hi: number[],
  relations: readonly Relation[],
  budget: { left: number },
  work: WorkBudget,
): number[] | false | undefined {
  budget.left -= 1;
  if (budget.left < 0) return undefined;
  if (!propagate(lo, hi, relations, work)) return false;
  let pick = -1;
  let width = Number.POSITIVE_INFINITY;
  for (let cell = 0; cell < lo.length; cell += 1) {
    const w = (hi[cell] as number) - (lo[cell] as number);
    if (w > 0 && w < width) {
      width = w;
      pick = cell;
    }
  }
  if (pick < 0) return lo;
  const mid = Math.floor(((lo[pick] as number) + (hi[pick] as number)) / 2);
  let undecided = false;
  for (const [from, to] of [
    [lo[pick] as number, mid],
    [mid + 1, hi[pick] as number],
  ] as const) {
    const nextLo = [...lo];
    const nextHi = [...hi];
    nextLo[pick] = from;
    nextHi[pick] = to;
    const result = solvable(nextLo, nextHi, relations, budget, work);
    if (result !== undefined && result !== false) return result;
    if (result === undefined) undecided = true;
  }
  return undecided ? undefined : false;
}

/**
 * The hidden counts from 1 to 4 that a reader can work out exactly (a 0 that
 * can be worked out names nobody and is not checked). Exact: for each such
 * count, each value it may have (1 to 4, or from its floor) is tried against
 * all the relations at once (equalities, "at least" and the floors), by
 * integer search; a count with one possible value is exposed. A count the
 * search cannot decide within its budget is counted as exposed, so the report
 * errs towards hiding more. `only` limits the check to some cells. `memo`
 * carries what earlier checks of the same report learnt; it must only be
 * shared between checks whose hidden sets grow (see DisclosureMemo). When the
 * whole report runs over `work`, DisclosureBudgetExceeded is thrown.
 */
export function exposedCells(
  values: readonly number[],
  hidden: ReadonlyMap<number, Hidden>,
  relations: readonly Relation[],
  floors: ReadonlyMap<number, number> = new Map(),
  only?: ReadonlySet<number>,
  memo: DisclosureMemo = disclosureMemo(),
  work: WorkBudget = workBudget(),
): Set<number> {
  // No count of the report is above the sum of all of them: a cap for a count
  // hidden only to protect another, which has no upper bound of its own.
  const BIG = values.reduce((n, value) => n + value, 0) + SMALL_MAX;
  const lo0: number[] = [];
  const hi0: number[] = [];
  values.forEach((value, cell) => {
    const kind = hidden.get(cell);
    lo0.push(
      kind === undefined ? value : kind === "small" ? (floors.get(cell) ?? 0) : SMALL_MAX + 1,
    );
    hi0.push(kind === undefined ? value : kind === "small" ? SMALL_MAX : BIG);
  });
  const exposed = new Set<number>();
  if (!propagate(lo0, hi0, relations, work)) return new Set(hidden.keys());
  // The real counts are one solution; each solution found adds its values.
  const { witnesses, safe } = memo;
  for (const [cell, kind] of hidden)
    if (kind === "small" && !witnesses.has(cell))
      witnesses.set(cell, new Set([values[cell] as number]));
  for (const [cell, kind] of hidden) {
    if (kind !== "small" || (only !== undefined && !only.has(cell))) continue;
    if ((values[cell] as number) === 0 || safe.has(cell)) continue;
    const seen = witnesses.get(cell) as Set<number>;
    let undecided = false;
    for (let v = lo0[cell] as number; v <= (hi0[cell] as number); v += 1) {
      if (seen.has(v)) continue;
      const lo = [...lo0];
      const hi = [...hi0];
      lo[cell] = v;
      hi[cell] = v;
      const result = solvable(lo, hi, relations, { left: NODE_BUDGET }, work);
      if (result === undefined) {
        undecided = true;
        break;
      }
      // A solution shows one possible value of every hidden count at once.
      if (result !== false)
        for (const [other, set] of witnesses) {
          set.add(result[other] as number);
          if (set.size > 1) safe.add(other);
        }
    }
    if (undecided || seen.size <= 1) exposed.add(cell);
    else safe.add(cell);
  }
  return exposed;
}

/** A copy of a memo, for a trial whose hidden set may be thrown away. */
function copyMemo(memo: DisclosureMemo): DisclosureMemo {
  return {
    witnesses: new Map([...memo.witnesses].map(([cell, set]) => [cell, new Set(set)])),
    safe: new Set(memo.safe),
  };
}

/**
 * Which cells to hide: every count below five ("small"), and then, while a
 * small count from 1 to 4 can be worked out, a shown count that shares a
 * relation with it ("complement"): the smallest that covers it on its own,
 * else the smallest. A count of 0 that can be worked
 * out names nobody and needs no protection. While a leak has a shown
 * neighbour in `prefer`, only those are tried and hidden (SRV-IZVJESCA-
 * USTANOVE-DODATAK: a count only a narrowed answer or the totals show, before
 * one of the report itself); with none, the order above. `initial` is hidden
 * from the start (the hiding of the report itself).
 */
export function protectSmallCounts(
  values: readonly number[],
  relations: readonly Relation[],
  minimum = SMALL_MAX + 1,
  floors: ReadonlyMap<number, number> = new Map(),
  memo: DisclosureMemo = disclosureMemo(),
  work: WorkBudget = workBudget(),
  prefer: ReadonlySet<number> = new Set(),
  initial: ReadonlyMap<number, Hidden> = new Map(),
): Map<number, Hidden> {
  const hidden = new Map<number, Hidden>(initial);
  values.forEach((value, cell) => {
    if (value < minimum) hidden.set(cell, "small");
  });
  const neighbours = values.map(() => new Set<number>());
  for (const relation of relations)
    for (const a of relation.terms.keys())
      for (const b of relation.terms.keys()) if (a !== b) neighbours[a]?.add(b);
  for (let guard = 0; guard <= values.length; guard += 1) {
    const first = exposedCells(values, hidden, relations, floors, undefined, memo, work);
    const leaks = [...first].filter(
      (cell) => hidden.get(cell) === "small" && (values[cell] as number) > 0,
    );
    if (leaks.length === 0) return hidden;
    const shown = (cells: Iterable<number>) =>
      [...cells]
        .filter((cell) => !hidden.has(cell))
        .sort(
          (a, b) =>
            Number(!prefer.has(a)) - Number(!prefer.has(b)) ||
            (values[a] as number) - (values[b] as number) ||
            a - b,
        );
    let added = false;
    let exposed: Set<number> | undefined = first;
    for (const leak of leaks.sort((a, b) => a - b)) {
      // An earlier cover in this round may have covered this leak too.
      exposed ??= exposedCells(values, hidden, relations, floors, undefined, memo, work);
      if (!exposed.has(leak)) continue;
      // The smallest shown neighbour that covers the leak on its own (a few
      // are tried); else the smallest shown neighbour; else the smallest
      // shown cell in any relation; else nothing is left to hide behind.
      // A preferred neighbour is hidden before any other, even one that
      // would cover the leak on its own; the others only when none is left.
      const neighbouring = shown(neighbours[leak] as Set<number>);
      const preferred = neighbouring.filter((cell) => prefer.has(cell));
      const candidates = preferred.length > 0 ? preferred : neighbouring;
      // A trial's hidden set may be dropped, so it learns on a copy of the
      // memo; the copy of the chosen one becomes the memo.
      let chosenMemo: DisclosureMemo | undefined;
      const covering = candidates.slice(0, TRIALS).find((cell) => {
        const trial = new Map(hidden).set(cell, "complement");
        const trialMemo = copyMemo(memo);
        const covered = !exposedCells(
          values,
          trial,
          relations,
          floors,
          new Set([leak]),
          trialMemo,
          work,
        ).has(leak);
        if (covered) chosenMemo = trialMemo;
        return covered;
      });
      if (covering !== undefined && chosenMemo !== undefined) {
        memo.witnesses = chosenMemo.witnesses;
        memo.safe = chosenMemo.safe;
      }
      const next =
        covering ??
        candidates[0] ??
        shown(neighbours.flatMap((set, cell) => (set.size > 0 ? [cell] : [])))[0];
      if (next === undefined) continue;
      hidden.set(next, "complement");
      added = true;
      exposed = undefined;
    }
    if (!added) return hidden;
  }
  return hidden;
}
