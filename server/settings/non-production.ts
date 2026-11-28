// The one definition of production (moved verbatim from
// server/external/srce-auth/config.ts for S-1H.7, DAN-938-1, so the startup
// check of the test mode and the login configuration share it; the entry
// point and server/config may not import external/srce-auth).

// The only environments where the fake provider and plain http may run.
const NON_PRODUCTION = new Set(["development", "test"]);

/**
 * The deployment gate of everything that exists only locally and in CI: the
 * fake provider here, the development receipt signer of evidence ingest.
 * An allowlist, so an unset, empty or misspelt NODE_ENV is production.
 */
export function isNonProductionBuild(nodeEnv: string | undefined): boolean {
  return NON_PRODUCTION.has(nodeEnv ?? "");
}

// F4S-16: NODE_ENV development or test opens more than the fake provider (no
// HSTS, the development receipt signer, local storage), so it is refused
// together with a public https address, where only a misplaced value could
// have put it. Local work and CI run on loopback or on names that never
// resolve publicly (RFC 2606 and 6761, as the fake provider's issuer rule in
// external/srce-auth/config.ts); every other https host is public here, an
// address literal outside loopback included.
const LOOPBACK_V4 = /^127(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/u;
const NON_PUBLIC_NAMES = ["localhost", "test", "example", "invalid", "local", "internal"];

/** True for a loopback host or a name under a special-use top-level domain. */
export function isLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.+$/u, "");
  if (host === "[::1]" || LOOPBACK_V4.test(host)) return true;
  const top = host.slice(host.lastIndexOf(".") + 1);
  return host !== "" && NON_PUBLIC_NAMES.includes(top);
}

/** True when the value is an https URL whose host is not local (isLocalHost). */
export function isPublicHttpsAddress(value: string | undefined): boolean {
  if (value === undefined) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !isLocalHost(url.hostname);
  } catch {
    return false;
  }
}

/** The addresses a browser reaches the server on; one public https value is enough to refuse. */
const PUBLIC_ADDRESS_VARIABLES = ["APP_ORIGIN", "OIDC_REDIRECT_URI"] as const;

/**
 * The startup problem of a non-production build on a public https address,
 * by variable names only; empty in production and on local addresses.
 */
export function nonProductionAddressProblems(
  env: Readonly<Record<string, string | undefined>>,
): string[] {
  if (!isNonProductionBuild(ownString(env, "NODE_ENV"))) return [];
  return PUBLIC_ADDRESS_VARIABLES.filter((name) => isPublicHttpsAddress(ownString(env, name))).map(
    (name) => `NODE_ENV development or test is refused with a public https ${name}`,
  );
}

/** An own string value, else undefined (an inherited key or a getter counts as unset). */
function ownString(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
): string | undefined {
  const descriptor = Object.getOwnPropertyDescriptor(env, name);
  const value: unknown = descriptor?.value;
  return typeof value === "string" ? value : undefined;
}
