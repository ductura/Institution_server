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

/** The cells a reader can work out exactly, among the hidden ones. */
export function exposedCells(
  values: readonly number[],
  hidden: ReadonlyMap<number, Hidden>,
  relations: readonly Relation[],
  floors: ReadonlyMap<number, number> = new Map(),
): Set<number> {
  const exposed = new Set<number>();
  // A cell pinned by its bounds is known; with it known, the equalities may
  // fix more, which tighten the bounds again.
  for (;;) {
    const unknown = new Map([...hidden].filter(([cell]) => !exposed.has(cell)));
    const { lo, hi } = deriveBounds(values, unknown, relations, floors);
    let grew = false;
    for (const cell of unknown.keys()) {
      if ((lo[cell] as number) >= (hi[cell] as number)) {
        exposed.add(cell);
        grew = true;
      }
    }
    const left = new Set([...unknown.keys()].filter((cell) => !exposed.has(cell)));
    for (const cell of determinedByEqualities(relations, left)) {
      exposed.add(cell);
      grew = true;
    }
    if (!grew) return exposed;
  }
}

/**
 * Which cells to hide: every count below five ("small"), and then, while a
 * small count from 1 to 4 can be worked out, a shown count that shares a
 * relation with it ("complement"): the smallest that covers it on its own,
 * else the smallest. A count of 0 that can be worked
 * out names nobody and needs no protection.
 */
export function protectSmallCounts(
  values: readonly number[],
  relations: readonly Relation[],
  minimum = SMALL_MAX + 1,
  floors: ReadonlyMap<number, number> = new Map(),
): Map<number, Hidden> {
  const hidden = new Map<number, Hidden>();
  values.forEach((value, cell) => {
    if (value < minimum) hidden.set(cell, "small");
  });
  const neighbours = values.map(() => new Set<number>());
  for (const relation of relations)
    for (const a of relation.terms.keys())
      for (const b of relation.terms.keys()) if (a !== b) neighbours[a]?.add(b);
  for (let guard = 0; guard <= values.length; guard += 1) {
    const first = exposedCells(values, hidden, relations, floors);
    const leaks = [...first].filter(
      (cell) => hidden.get(cell) === "small" && (values[cell] as number) > 0,
    );
    if (leaks.length === 0) return hidden;
    const shown = (cells: Iterable<number>) =>
      [...cells]
        .filter((cell) => !hidden.has(cell))
        .sort((a, b) => (values[a] as number) - (values[b] as number) || a - b);
    let added = false;
    let exposed: Set<number> | undefined = first;
    for (const leak of leaks.sort((a, b) => a - b)) {
      // An earlier cover in this round may have covered this leak too.
      exposed ??= exposedCells(values, hidden, relations, floors);
      if (!exposed.has(leak)) continue;
      // The smallest shown neighbour that covers the leak on its own (a few
      // are tried); else the smallest shown neighbour; else the smallest
      // shown cell in any relation; else nothing is left to hide behind.
      const candidates = shown(neighbours[leak] as Set<number>);
      const covering = candidates.slice(0, TRIALS).find((cell) => {
        const trial = new Map(hidden).set(cell, "complement");
        return !exposedCells(values, trial, relations, floors).has(leak);
      });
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
