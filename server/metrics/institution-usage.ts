// NF-O-POTROSNJA-SRV: the usage of one institution for an operator, per month.
// The service is pure: it chooses the month from the query and turns the
// database's totals (app.institution_usage, a jsonb object) into the answer.
// Anything else in the database's object, such as a field a later migration
// might add, never reaches the answer; a missing or malformed total is an
// error, never a zero. Only totals of the institution exist here: no
// identifier, no number per person.

/** The roles an institution buys seats for, in the order of the answer. */
export const USAGE_SEAT_ROLES = [
  "student",
  "teacher",
  "network_engineer",
  "institution_admin",
] as const;
export type UsageSeatRole = (typeof USAGE_SEAT_ROLES)[number];

/** At most this many providers in one answer (the contract's bound). */
export const USAGE_MAX_PROVIDERS = 64;

const MONTH_RE = /^(20[0-9]{2})-(0[1-9]|1[0-2])$/u;
const PROVIDER_RE = /^[a-z0-9][a-z0-9-]{0,63}$/u;
const AS_OF_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/u;

export type UsageSeat = {
  readonly role: UsageSeatRole;
  readonly allowed: number | null;
  readonly occupied: number;
};
export type UsageProvider = {
  readonly providerId: string;
  readonly requests: number;
  readonly estimatedCostMicroEur: number;
};
export type InstitutionUsageAnswer = {
  readonly month: string;
  readonly asOf: string;
  readonly seats: UsageSeat[] | null;
  readonly assistant: {
    readonly providers: UsageProvider[];
    readonly refusedRequests: number;
  };
  readonly storage: {
    readonly serverDatabaseBytes: number | null;
    readonly objectBytes: null;
    readonly objectSource: "not_available";
  };
};

/**
 * The month the query asks for: `{ monthStart: "YYYY-MM-01" }` for `month`
 * as YYYY-MM, `{ monthStart: null }` without one (the database then takes
 * its current month in Zagreb, so the server's clock never decides), and
 * undefined for a malformed month (the route's 422). A month after the
 * current one is the database's ZD422.
 */
export function usageMonthStart(
  month: string | undefined,
): { readonly monthStart: string | null } | undefined {
  if (month === undefined) return { monthStart: null };
  return MONTH_RE.test(month) ? { monthStart: `${month}-01` } : undefined;
}

class InvalidUsage extends Error {
  constructor() {
    super("institution usage: invalid answer of the database");
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const total = (value: unknown): number => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new InvalidUsage();
  return value;
};

function seatsOf(value: unknown): UsageSeat[] | null {
  if (value === null) return null;
  if (!Array.isArray(value) || value.length !== USAGE_SEAT_ROLES.length) throw new InvalidUsage();
  return USAGE_SEAT_ROLES.map((role, index) => {
    const seat: unknown = value[index];
    if (!isRecord(seat) || seat.role !== role) throw new InvalidUsage();
    const allowed = seat.allowed === null ? null : total(seat.allowed);
    if (allowed !== null && allowed > 1_000_000) throw new InvalidUsage();
    return { role, allowed, occupied: total(seat.occupied) };
  });
}

function providersOf(value: unknown): UsageProvider[] {
  if (!Array.isArray(value) || value.length > USAGE_MAX_PROVIDERS) throw new InvalidUsage();
  const seen = new Set<string>();
  return value.map((item: unknown) => {
    if (!isRecord(item)) throw new InvalidUsage();
    const providerId = item.provider;
    if (typeof providerId !== "string" || !PROVIDER_RE.test(providerId) || seen.has(providerId)) {
      throw new InvalidUsage();
    }
    seen.add(providerId);
    return {
      providerId,
      requests: total(item.requests),
      estimatedCostMicroEur: total(item.costMicro),
    };
  });
}

/**
 * The answer from the database's object for the month asked (YYYY-MM-01, or
 * null for the current one, which the database chose). Throws when the
 * object is not exactly what app.institution_usage returns.
 */
export function toInstitutionUsage(
  raw: unknown,
  monthStart: string | null,
): InstitutionUsageAnswer {
  if (!isRecord(raw) || typeof raw.month !== "string" || !MONTH_RE.test(raw.month)) {
    throw new InvalidUsage();
  }
  const month = raw.month;
  if (monthStart !== null && `${month}-01` !== monthStart) throw new InvalidUsage();
  const asOf = typeof raw.asOf === "string" && AS_OF_RE.test(raw.asOf) ? new Date(raw.asOf) : null;
  if (asOf === null || Number.isNaN(asOf.getTime())) throw new InvalidUsage();
  if (raw.objectBytes !== null) throw new InvalidUsage();
  const seats = seatsOf(raw.seats);
  const serverDatabaseBytes = raw.databaseBytes === null ? null : total(raw.databaseBytes);
  // Seats and storage are a state of now: both or neither.
  if ((seats === null) !== (serverDatabaseBytes === null)) throw new InvalidUsage();
  return {
    month,
    asOf: asOf.toISOString(),
    seats,
    assistant: {
      providers: providersOf(raw.providers),
      refusedRequests: total(raw.refusedRequests),
    },
    storage: { serverDatabaseBytes, objectBytes: null, objectSource: "not_available" },
  };
}
