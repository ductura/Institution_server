// LTI13-SRV: the configuration of the LTI 1.3 tool, from the server's
// environment only (§6: set up on staging together with the owner). Nothing of
// it is a row, and nothing of it is ever logged.
//
//   DUCTURA_LTI13_PLATFORMS  JSON array of the platform registrations, each
//                            exactly {institution, issuer, clientId,
//                            authorizationEndpoint, jwksUri, tokenEndpoint,
//                            deploymentIds, aaiIdentityClaim}: institution the
//                            slug of the institution the platform belongs to,
//                            aaiIdentityClaim the claim of its id token that
//                            carries the person's AAI@EduHr identity
//                            (lis_person_sourcedid or ext_user_username)
//   DUCTURA_LTI13_TOOL_KEY   the tool's RSA private key (PKCS#8 PEM, at least
//                            2048 bits; "\n" may stand for a line break): a
//                            secret, never in the repository
//   DUCTURA_LTI13_TOOL_KEY_ID  the key's id in the published key set
//
// All three unset: the tool is off and every LTI route answers 503. One or two
// set, or any of them malformed: the server refuses to start (lti13Problems).
import { createPrivateKey, type KeyObject } from "node:crypto";

import {
  assertRegistration,
  createLocalSigner,
  type PlatformRegistration,
  type ToolSigner,
} from "../../external/lti13/index.ts";

type Env = Readonly<Record<string, string | undefined>>;

export type Lti13Registration = PlatformRegistration & { readonly institution: string };

export type Lti13Config = {
  readonly registrations: readonly Lti13Registration[];
  readonly signer: ToolSigner;
  /** The tool's own origin (APP_ORIGIN): targets and Deep Linking items live here. */
  readonly toolOrigin: string;
};

export const LTI13_ENV = [
  "DUCTURA_LTI13_PLATFORMS",
  "DUCTURA_LTI13_TOOL_KEY",
  "DUCTURA_LTI13_TOOL_KEY_ID",
] as const;

/** The most registrations one server keeps. */
export const LTI13_MAX_REGISTRATIONS = 50;

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/u;
const KID = /^[A-Za-z0-9._-]{1,255}$/u;
const KEYS = [
  "aaiIdentityClaim",
  "authorizationEndpoint",
  "clientId",
  "deploymentIds",
  "institution",
  "issuer",
  "jwksUri",
  "tokenEndpoint",
].join();

class Invalid extends Error {}

function registrationOf(value: unknown): Lti13Registration {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Invalid();
  const raw = value as Record<string, unknown>;
  if (Object.keys(raw).sort().join() !== KEYS) throw new Invalid();
  const { institution, deploymentIds } = raw;
  if (typeof institution !== "string" || !SLUG.test(institution)) throw new Invalid();
  if (
    !Array.isArray(deploymentIds) ||
    deploymentIds.length > 100 ||
    !deploymentIds.every((id) => typeof id === "string") ||
    new Set(deploymentIds).size !== deploymentIds.length
  )
    throw new Invalid();
  const registration = {
    institution,
    issuer: raw.issuer as string,
    clientId: raw.clientId as string,
    authorizationEndpoint: raw.authorizationEndpoint as string,
    jwksUri: raw.jwksUri as string,
    tokenEndpoint: raw.tokenEndpoint as string,
    deploymentIds: deploymentIds as string[],
    aaiIdentityClaim: raw.aaiIdentityClaim as PlatformRegistration["aaiIdentityClaim"],
  };
  try {
    assertRegistration(registration);
  } catch {
    throw new Invalid();
  }
  return registration;
}

/** The registrations from their JSON; throws on anything malformed or doubled. */
export function parseLti13Platforms(text: string): Lti13Registration[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Invalid();
  }
  if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > LTI13_MAX_REGISTRATIONS)
    throw new Invalid();
  const registrations = parsed.map(registrationOf);
  const pairs = new Set(registrations.map((r) => `${r.issuer}\u0000${r.clientId}`));
  if (pairs.size !== registrations.length) throw new Invalid();
  return registrations;
}

function privateKeyOf(pem: string): KeyObject {
  let key: KeyObject;
  try {
    key = createPrivateKey({ key: pem.replace(/\\n/gu, "\n"), format: "pem" });
  } catch {
    throw new Invalid();
  }
  const bits = key.asymmetricKeyDetails?.modulusLength;
  if (key.asymmetricKeyType !== "rsa" || bits === undefined || bits < 2048) throw new Invalid();
  return key;
}

function set(env: Env, name: string): string | undefined {
  const value = env[name];
  return value === undefined || value.trim() === "" ? undefined : value;
}

/**
 * The configuration, or null when the tool is off (all three unset, or no tool
 * origin). Throws when it is partly set or malformed; lti13Problems says so at
 * start-up first.
 */
export function lti13ConfigFrom(env: Env, toolOrigin: string | null): Lti13Config | null {
  const platforms = set(env, "DUCTURA_LTI13_PLATFORMS");
  const pem = set(env, "DUCTURA_LTI13_TOOL_KEY");
  const kid = set(env, "DUCTURA_LTI13_TOOL_KEY_ID");
  if (platforms === undefined && pem === undefined && kid === undefined) return null;
  if (platforms === undefined || pem === undefined || kid === undefined || !KID.test(kid))
    throw new Invalid();
  const registrations = parseLti13Platforms(platforms);
  const signer = createLocalSigner(kid, privateKeyOf(pem));
  return toolOrigin === null ? null : { registrations, signer, toolOrigin };
}

/** Start-up problems of the configuration; never a value, only the names. */
export function lti13Problems(env: Env): string[] {
  try {
    lti13ConfigFrom(env, "https://lti.invalid");
    return [];
  } catch {
    return [`${LTI13_ENV.join(", ")}: set all three or none, each well formed (LTI13-SRV)`];
  }
}
