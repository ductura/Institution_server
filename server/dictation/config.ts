// The switch and the address of the recognition process, from the environment.
// Dictation is off unless DUCTURA_DICTATION_ENABLED is "1", and then
// DUCTURA_DICTATION_ORIGIN must name a process in our own network: a loopback
// or private address, or a host name without a dot, as the services of one
// private network are named. Any other address or name is a startup problem, so
// speech is never sent to an outside service. Problems name the variable, never
// its value.
type Env = Readonly<Record<string, string | undefined>>;

export const DICTATION_ENABLED_VARIABLE = "DUCTURA_DICTATION_ENABLED";
export const DICTATION_ORIGIN_VARIABLE = "DUCTURA_DICTATION_ORIGIN";

// Canonical spellings only (compared with URL.origin below), so an address
// written as a number or in hexadecimal never passes as a host name.
const OCTET = "(?:0|[1-9][0-9]{0,2})";
const INTERNAL_HOSTS: readonly RegExp[] = [
  new RegExp(`^127\\.${OCTET}\\.${OCTET}\\.${OCTET}$`, "u"),
  new RegExp(`^10\\.${OCTET}\\.${OCTET}\\.${OCTET}$`, "u"),
  new RegExp(`^172\\.(?:1[6-9]|2[0-9]|3[01])\\.${OCTET}\\.${OCTET}$`, "u"),
  new RegExp(`^192\\.168\\.${OCTET}\\.${OCTET}$`, "u"),
  /^\[::1\]$/u,
  /^\[f[cd][0-9a-f]{2}:[0-9a-f:]+\]$/u,
  /^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/u,
];

/** Whether the value is a bare http://host[:port] of our own network, as URL prints it. */
export function isInternalOrigin(value: string): boolean {
  const url = URL.parse(value);
  return (
    url !== null &&
    url.protocol === "http:" &&
    url.origin === value &&
    INTERNAL_HOSTS.some((host) => host.test(url.hostname))
  );
}

/** The startup problems of the two variables; empty while dictation is off. */
export function dictationProblems(env: Env): string[] {
  const enabled = env[DICTATION_ENABLED_VARIABLE] ?? "";
  if (enabled === "" || enabled === "0") return [];
  if (enabled !== "1") return [`${DICTATION_ENABLED_VARIABLE} must be 1 or 0`];
  return isInternalOrigin(env[DICTATION_ORIGIN_VARIABLE] ?? "")
    ? []
    : [
        `${DICTATION_ORIGIN_VARIABLE} must be http://host[:port] of a process in our own network when ${DICTATION_ENABLED_VARIABLE} is 1`,
      ];
}

/** The origin of the recognition process, or null while dictation is off. */
export function dictationOrigin(env: Env): string | null {
  const origin = env[DICTATION_ORIGIN_VARIABLE] ?? "";
  return env[DICTATION_ENABLED_VARIABLE] === "1" && isInternalOrigin(origin) ? origin : null;
}
