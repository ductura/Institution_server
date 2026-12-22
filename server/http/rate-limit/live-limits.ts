// ARH-S5g (Ductus#2077 c.7929043084): the limits in force, from the environment
// and the global network_security settings. A valid setting applies; a
// DUCTURA_RATE_LIMIT_* variable that is set stays the upper bound, so the
// operator's limit can be tightened in the console but never loosened there.
// A setting below the catalogue's minimum (minSettingOf) is not valid; only the
// variable may set a lower limit.
// Without a setting the variable applies, or the default. The limiters read
// current() per request, which never waits: one background read every
// RATE_LIMIT_REFRESH_MS replaces it. A failed read keeps the last known limits,
// so the database can neither switch the limiter off nor fail a request.
import { logEvent } from "../../log/index.ts";
import {
  DEFAULT_RATE_LIMITS,
  MAX_LIMIT,
  minSettingOf,
  RATE_LIMIT_CLASSES,
  type RateLimits,
} from "../../traffic/index.ts";

/** How often the settings are read again; a change applies within this time. */
export const RATE_LIMIT_REFRESH_MS = 30_000;

/** One failed read is retried in silence; the second in a row is an outage worth a line. */
const FAILURES_TO_LOG = 2;

type Reader = () => Promise<ReadonlyMap<string, unknown>>;

export type LiveRateLimits = {
  /** The limits in force; the same object until a limit changes. */
  readonly current: () => RateLimits;
  /** Reads now and then every RATE_LIMIT_REFRESH_MS, until stop(). */
  readonly start: (read: Reader) => void;
  /** Ends the reads; the answer of one still running is ignored. */
  readonly stop: () => void;
};

const isSetting = (value: unknown, defaultLimit: number): value is number =>
  Number.isInteger(value) &&
  (value as number) >= minSettingOf(defaultLimit) &&
  (value as number) <= MAX_LIMIT;

/** `limits` are those of readRateLimitConfig(env): the variable, or the default. */
export function createLiveRateLimits(
  env: NodeJS.ProcessEnv,
  limits: RateLimits,
  log: typeof logEvent = logEvent,
): LiveRateLimits {
  let current = limits;
  let ignored: ReadonlySet<string> = new Set();
  let failures = 0;
  let reading = false;
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;

  function apply(stored: ReadonlyMap<string, unknown>): void {
    const invalid = new Set<string>();
    const limitOf = (name: string, base: number, defaultLimit: number): number => {
      const key = `network.rate_limit_${name}`;
      if (!stored.has(key)) return base;
      const value = stored.get(key);
      if (!isSetting(value, defaultLimit)) {
        invalid.add(key);
        return base;
      }
      const isBounded = env[`DUCTURA_RATE_LIMIT_${name.toUpperCase()}`] !== undefined;
      return isBounded ? Math.min(base, value) : value;
    };
    const entries = RATE_LIMIT_CLASSES.map((name) => {
      const { perIp, perAccount } = limits[name];
      const defaults = DEFAULT_RATE_LIMITS[name];
      const own = {
        perIp: limitOf(`${name}_per_ip`, perIp, defaults.perIp),
        perAccount:
          perAccount === null || defaults.perAccount === null
            ? null
            : limitOf(`${name}_per_account`, perAccount, defaults.perAccount),
      };
      return [name, Object.freeze(own)] as const;
    });
    const next = Object.freeze(Object.fromEntries(entries)) as RateLimits;
    const isChanged = RATE_LIMIT_CLASSES.some(
      (name) =>
        next[name].perIp !== current[name].perIp ||
        next[name].perAccount !== current[name].perAccount,
    );
    if (isChanged) current = next;
    // The key alone, never the value, and only when it becomes invalid.
    for (const key of invalid) {
      if (!ignored.has(key)) log("warn", "rate_limit.setting_ignored", { key });
    }
    ignored = invalid;
  }

  async function refresh(read: Reader): Promise<void> {
    if (reading || stopped) return;
    reading = true;
    try {
      const stored = await read();
      if (stopped) return;
      apply(stored);
      if (failures >= FAILURES_TO_LOG) log("info", "rate_limit.settings_restored");
      failures = 0;
    } catch {
      // The reason stays out of the log: a driver's message can carry a host.
      failures += 1;
      if (!stopped && failures === FAILURES_TO_LOG) log("warn", "rate_limit.settings_unavailable");
    } finally {
      reading = false;
    }
  }

  return {
    current: () => current,
    start(read) {
      if (stopped || timer !== undefined) return;
      timer = setInterval(() => void refresh(read), RATE_LIMIT_REFRESH_MS);
      timer.unref();
      void refresh(read);
    },
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
