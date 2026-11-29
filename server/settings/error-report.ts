// Error monitoring target from the environment (DAN-1567, baza-i-pogon §4.9).
// SENTRY_DSN is optional and works for GlitchTip and Sentry alike. Unset, the
// error reporter does nothing and opens no connection. Set, it must be an
// https DSN of the form https://<public key>@<host>/<project number>. Only an
// own data property counts (as in metrics-interval.ts); problems name the
// variable, never its value, because a DSN is a credential. An empty value is
// as if unset: Render leaves a variable declared without a value empty.
import { isNonProductionBuild } from "./non-production.ts";
import { isStagingDeployment } from "./deployment.ts";

type Env = Readonly<Record<string, string | undefined>>;

export const ERROR_REPORT_VARIABLE = "SENTRY_DSN";
export type ErrorReportEnvironment = "production" | "staging" | "development";

export type ErrorReportSettings = {
  /** Where the envelope goes, `https://host/api/<project>/envelope/`. */
  readonly endpoint: string;
  readonly publicKey: string;
};

const DSN_RE = /^https:\/\/([0-9A-Za-z]{8,64})@([A-Za-z0-9.-]{1,253})\/([1-9][0-9]{0,31})$/u;

function ownValue(env: Env): string | null | undefined {
  const descriptor = Object.getOwnPropertyDescriptor(env, ERROR_REPORT_VARIABLE);
  if (descriptor === undefined) return undefined;
  const value: unknown = descriptor.value;
  // Render and compose leave a declared variable empty: empty is as if unset.
  if (value === "") return undefined;
  return typeof value === "string" ? value : null;
}

/** The settings, or null when the variable is unset or not a usable DSN. */
export function errorReportSettings(env: Env): ErrorReportSettings | null {
  const value = ownValue(env);
  if (typeof value !== "string") return null;
  const match = DSN_RE.exec(value);
  if (match === null) return null;
  return Object.freeze({
    endpoint: `https://${match[2]}/api/${match[3]}/envelope/`,
    publicKey: match[1] as string,
  });
}

/** The problem of SENTRY_DSN, by variable name only; empty when unset or usable. */
export function errorReportProblems(env: Env): string[] {
  const value = ownValue(env);
  if (value === undefined || errorReportSettings(env) !== null) return [];
  return [`${ERROR_REPORT_VARIABLE} is not an https DSN of the form https://key@host/project`];
}

/** The environment label sent with a report: staging, development (and test builds) or production. */
export function errorReportEnvironment(env: Env): ErrorReportEnvironment {
  if (isStagingDeployment(env)) return "staging";
  const nodeEnv = Object.getOwnPropertyDescriptor(env, "NODE_ENV")?.value as unknown;
  return isNonProductionBuild(typeof nodeEnv === "string" ? nodeEnv : undefined)
    ? "development"
    : "production";
}
