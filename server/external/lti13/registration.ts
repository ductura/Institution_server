import { Lti13Error } from "./errors.ts";

/**
 * One platform registration (a Moodle or Merlin site) for one institution.
 * The data comes from the institution's settings; the tool's private key is
 * never part of it (it stays behind `ToolSigner`). A registration names the
 * deployments it accepts: a token for any other `deployment_id` is refused.
 */
export type PlatformRegistration = {
  /** The platform's `iss`, compared byte for byte, never normalised. */
  issuer: string;
  clientId: string;
  authorizationEndpoint: string;
  /** Where the platform publishes the keys that sign its id tokens. */
  jwksUri: string;
  /** Where the tool asks for access tokens (AGS, NRPS). */
  tokenEndpoint: string;
  deploymentIds: readonly string[];
};

const MAX_FIELD_CHARS = 2048;

function httpsUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > MAX_FIELD_CHARS) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return url.protocol === "https:" && url.username === "" && url.password === "" && url.hash === "";
}

/** Checks the shape of a registration read from settings; throws `registration`. */
export function assertRegistration(value: PlatformRegistration): PlatformRegistration {
  const idOk = (v: unknown): v is string =>
    typeof v === "string" && v !== "" && v.length <= 255 && !/[\p{Cc}\p{Cf}]/u.test(v);
  if (
    !httpsUrl(value.issuer) ||
    !idOk(value.clientId) ||
    !httpsUrl(value.authorizationEndpoint) ||
    !httpsUrl(value.jwksUri) ||
    !httpsUrl(value.tokenEndpoint) ||
    value.deploymentIds.length === 0 ||
    !value.deploymentIds.every(idOk)
  )
    throw new Lti13Error("registration");
  return value;
}

/** The registration for an `iss` (and, when sent, a `client_id`); undefined when unknown. */
export function findRegistration(
  registrations: readonly PlatformRegistration[],
  issuer: string,
  clientId?: string,
): PlatformRegistration | undefined {
  const found = registrations.filter(
    (r) => r.issuer === issuer && (clientId === undefined || r.clientId === clientId),
  );
  // Two registrations for one issuer without a client id is ambiguous: refuse.
  return found.length === 1 ? found[0] : undefined;
}
