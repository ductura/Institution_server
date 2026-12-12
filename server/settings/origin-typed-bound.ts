// ED-NEMOGUC-UNOS-SRV: the coarse bound of the server's check of ranges a
// client declares as typed, from the environment. Two variables, set together:
// ORIGIN_TYPED_BOUND, whole code points per second of the server's own clock,
// and ORIGIN_TYPED_RESERVE, whole code points always allowed on top. Both unset
// turn the check off: the ranges are recorded as declared, without the check
// and with no mark of it, and the server logs that once at startup (by the
// variable names only). Only one of them set is a startup problem, never a silent default.
// The values are set by the operator and never written in the repository, a
// log or a test (every value in the tests is invented). Only an own data
// property counts: an inherited key is as if unset, and a getter is refused
// without being called. Problems name the variable, never its value.
type Env = Readonly<Record<string, string | undefined>>;

export type OriginTypedBound = {
  /** Whole code points per second. */
  readonly perSecond: number;
  /** Whole code points always allowed on top. */
  readonly reserve: number;
};

const BOUND = "ORIGIN_TYPED_BOUND";
const RESERVE = "ORIGIN_TYPED_RESERVE";
export const ORIGIN_TYPED_BOUND_MIN = 1;
export const ORIGIN_TYPED_BOUND_MAX = 100_000;
export const ORIGIN_TYPED_RESERVE_MIN = 1;
export const ORIGIN_TYPED_RESERVE_MAX = 1_000_000;
const DIGITS_RE = /^[1-9]\d{0,6}$/u;

/** The own value: undefined when unset, null when it is not a plain string. */
function ownValue(env: Env, name: string): string | null | undefined {
  const descriptor = Object.getOwnPropertyDescriptor(env, name);
  if (descriptor === undefined) return undefined;
  const value: unknown = descriptor.value;
  return typeof value === "string" ? value : null;
}

function parse(value: string | null | undefined, min: number, max: number): number | null {
  if (typeof value !== "string" || !DIGITS_RE.test(value)) return null;
  const n = Number(value);
  return n >= min && n <= max ? n : null;
}

/** The problems of the two variables, by name only; empty when both unset or both usable. */
export function originTypedBoundProblems(env: Env): string[] {
  const bound = ownValue(env, BOUND);
  const reserve = ownValue(env, RESERVE);
  if (bound === undefined && reserve === undefined) return [];
  const problems: string[] = [];
  if (parse(bound, ORIGIN_TYPED_BOUND_MIN, ORIGIN_TYPED_BOUND_MAX) === null) {
    problems.push(
      `${BOUND} is not a whole number from ${ORIGIN_TYPED_BOUND_MIN} to ${ORIGIN_TYPED_BOUND_MAX}`,
    );
  }
  if (parse(reserve, ORIGIN_TYPED_RESERVE_MIN, ORIGIN_TYPED_RESERVE_MAX) === null) {
    problems.push(
      `${RESERVE} is not a whole number from ${ORIGIN_TYPED_RESERVE_MIN} to ${ORIGIN_TYPED_RESERVE_MAX}`,
    );
  }
  return problems;
}

/** The bound, or null when both are unset (check off); call only when the problems are empty. */
export function originTypedBound(env: Env): OriginTypedBound | null {
  const perSecond = parse(ownValue(env, BOUND), ORIGIN_TYPED_BOUND_MIN, ORIGIN_TYPED_BOUND_MAX);
  const reserve = parse(ownValue(env, RESERVE), ORIGIN_TYPED_RESERVE_MIN, ORIGIN_TYPED_RESERVE_MAX);
  return perSecond === null || reserve === null ? null : { perSecond, reserve };
}

/** The one startup line when the check is off: the variable names, never a value. */
export function originTypedBoundUnsetLine(env: Env): string | null {
  if (ownValue(env, BOUND) !== undefined || ownValue(env, RESERVE) !== undefined) return null;
  return JSON.stringify({
    event: "origin.typed_bound_unset",
    warning: `${BOUND} and ${RESERVE} are not set: typed ranges are recorded as declared, without the check`,
  });
}
