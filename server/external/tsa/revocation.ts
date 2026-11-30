import * as asn1js from "asn1js";
import * as pkijs from "pkijs";

import { readBody, type TsaFetch } from "./client.ts";
import { tsaFailure, type TsaErrorCode, type TsaResult } from "./errors.ts";
import {
  attempt,
  attemptAsync,
  bytesOf,
  equalBytes,
  integerMagnitude,
  parseCertificates,
  parseOne,
  strictDer,
} from "./verify.ts";

// Revocation material of a verified stamp's chain (ISTR-2 step 3, O-5 (b)):
// for every certificate on the path except the anchor, the CRL its issuer
// published, fetched right after the stamp and kept exactly as received, so the
// stamp stays checkable offline after the TSA certificate expires or is
// revoked. A CRL is kept only once it parses as DER, names the certificate's
// issuer, is signed by the next certificate on the path and was current at
// genTime (nextUpdate not before it). A CRL that lists the certificate makes
// the stamp unusable (TSA_REVOKED). Only CRLs from the certificates' own
// distribution points are used; OCSP is not needed for the pilot TSAs, whose
// certificates all carry a CRL distribution point.

/** A real CRL of a time-stamping CA is a few kilobytes; more is refused unread. */
export const MAX_CRL_BYTES = 1024 * 1024;
/** Distribution points tried per certificate; the rest are ignored. */
export const MAX_CRL_URLS = 3;
const OID_CRL_DISTRIBUTION_POINTS = "2.5.29.31";
/** RFC 5280 §5.2.4: a delta CRL only lists changes since its base CRL. */
const OID_DELTA_CRL_INDICATOR = "2.5.29.27";
/** RFC 5280 §5.2.5: the scope of the CRL. */
const OID_ISSUING_DISTRIBUTION_POINT = "2.5.29.28";
const OID_BASIC_CONSTRAINTS = "2.5.29.19";
const OID_KEY_USAGE = "2.5.29.15";
/** KeyUsage cRLSign is bit 6: 0x02 in the first byte. */
const CRL_SIGN_BIT = 0x02;

function isCa(certificate: pkijs.Certificate): boolean {
  const value = certificate.extensions?.find(
    (e) => e.extnID === OID_BASIC_CONSTRAINTS,
  )?.parsedValue;
  return value instanceof pkijs.BasicConstraints && value.cA === true;
}

/** RFC 5280 §6.3.3 (f): a CRL issuer whose keyUsage is present must have cRLSign. */
function maySignCrl(issuer: pkijs.Certificate): boolean {
  const extension = issuer.extensions?.find((e) => e.extnID === OID_KEY_USAGE);
  if (extension === undefined) return true;
  const bits = extension.parsedValue;
  if (!(bits instanceof asn1js.BitString)) return false;
  return ((bits.valueBlock.valueHexView[0] ?? 0) & CRL_SIGN_BIT) !== 0;
}
/** GeneralName uniformResourceIdentifier [6]. */
const GENERAL_NAME_URI = 6;

export type RevocationDeps = {
  readonly fetch: TsaFetch;
  readonly now: () => Date;
  readonly timeout?: (ms: number) => AbortSignal;
};

export type RevocationOptions = {
  /** Time allowed for one CRL request. */
  readonly timeoutMs: number;
  /** Allowed difference between thisUpdate and the local clock. */
  readonly clockSkewMs: number;
};

/** The http: and https: URIs of the certificate's CRL distribution points, in order. */
export function crlUrlsOf(certificate: pkijs.Certificate): string[] {
  const extension = certificate.extensions?.find((e) => e.extnID === OID_CRL_DISTRIBUTION_POINTS);
  const points = extension?.parsedValue;
  if (!(points instanceof pkijs.CRLDistributionPoints)) return [];
  const urls: string[] = [];
  for (const point of points.distributionPoints) {
    // An indirect CRL (cRLIssuer) or a partial one (reasons) is not read here.
    if (point.cRLIssuer !== undefined || point.reasons !== undefined) continue;
    const names = point.distributionPoint;
    if (!Array.isArray(names)) continue;
    for (const name of names) {
      if (name.type !== GENERAL_NAME_URI || typeof name.value !== "string") continue;
      if (/^https?:\/\/[^\s]+$/u.test(name.value)) urls.push(name.value);
    }
  }
  return urls.slice(0, MAX_CRL_URLS);
}

async function fetchCrl(
  url: string,
  options: RevocationOptions,
  deps: RevocationDeps,
): Promise<Uint8Array | null> {
  const signal = (deps.timeout ?? ((ms) => AbortSignal.timeout(ms)))(options.timeoutMs);
  try {
    const response = await deps.fetch(url, { method: "GET", signal, redirect: "error" });
    if (response.status !== 200) {
      await response.body?.cancel();
      return null;
    }
    return await readBody(response, MAX_CRL_BYTES);
  } catch {
    return null;
  }
}

/** The outer and the signed algorithm identifier are the same bytes. */
function sameAlgorithms(crl: pkijs.CertificateRevocationList): boolean {
  const der = (a: pkijs.AlgorithmIdentifier) => new Uint8Array(a.toSchema().toBER(false));
  return equalBytes(der(crl.signature), der(crl.signatureAlgorithm));
}

/**
 * A complete CRL whose silence about a certificate means "not revoked": not a
 * delta CRL (RFC 5280 §5.2.4, read without its base it misses revocations),
 * no partial or indirect scope (issuingDistributionPoint with onlySomeReasons,
 * indirectCRL or attribute certificates only, or a scope of only CA or only
 * end-entity certificates that leaves `certificate` out) and no critical CRL
 * or entry extension this check does not read.
 */
function completeCrl(
  crl: pkijs.CertificateRevocationList,
  certificate: pkijs.Certificate,
): boolean {
  for (const extension of crl.crlExtensions?.extensions ?? []) {
    if (extension.extnID === OID_DELTA_CRL_INDICATOR) return false;
    if (extension.extnID === OID_ISSUING_DISTRIBUTION_POINT) {
      const scope = extension.parsedValue;
      if (
        !(scope instanceof pkijs.IssuingDistributionPoint) ||
        scope.onlySomeReasons !== undefined ||
        scope.indirectCRL ||
        scope.onlyContainsAttributeCerts ||
        (scope.onlyContainsUserCerts && isCa(certificate)) ||
        (scope.onlyContainsCACerts && !isCa(certificate))
      )
        return false;
      continue;
    }
    if (extension.critical) return false;
  }
  return (crl.revokedCertificates ?? []).every(
    (entry) => !(entry.crlEntryExtensions?.extensions ?? []).some((e) => e.critical),
  );
}

/** Checks one CRL for `certificate`; ok(false) when it does not list it. */
async function checkCrl(
  der: Uint8Array,
  certificate: pkijs.Certificate,
  issuer: pkijs.Certificate,
  genTime: Date,
  now: Date,
  clockSkewMs: number,
): Promise<TsaResult<boolean>> {
  const asn = strictDer(der) ? parseOne(der) : null;
  const crl =
    asn === null ? null : attempt(() => new pkijs.CertificateRevocationList({ schema: asn }));
  if (crl === null || !sameAlgorithms(crl) || !completeCrl(crl, certificate))
    return tsaFailure("TSA_REVOCATION_INVALID");
  if (!maySignCrl(issuer)) return tsaFailure("TSA_REVOCATION_INVALID");
  if (!crl.issuer.isEqual(certificate.issuer) || !crl.issuer.isEqual(issuer.subject))
    return tsaFailure("TSA_REVOCATION_INVALID");
  if ((await attemptAsync(() => crl.verify({ issuerCertificate: issuer }))) !== true)
    return tsaFailure("TSA_REVOCATION_INVALID");
  const thisUpdate = crl.thisUpdate.value;
  const nextUpdate = crl.nextUpdate?.value;
  if (thisUpdate.getTime() > now.getTime() + clockSkewMs)
    return tsaFailure("TSA_REVOCATION_INVALID");
  if (nextUpdate !== undefined && nextUpdate < genTime) return tsaFailure("TSA_REVOCATION_INVALID");
  const serial = integerMagnitude(bytesOf(certificate.serialNumber.valueBlock.valueHexView));
  // Any entry for the serial counts as revoked, whatever its revocationDate
  // or reason: deliberately conservative (a complete CRL has no removeFromCRL).
  const listed = (crl.revokedCertificates ?? []).some((entry) =>
    equalBytes(integerMagnitude(bytesOf(entry.userCertificate.valueBlock.valueHexView)), serial),
  );
  return { ok: true, value: listed };
}

export type RevocationMaterial = {
  /** One CRL per certificate that has a usable one, in path order, each exactly as received. */
  readonly crls: readonly Uint8Array[];
  /**
   * Null when every certificate except the anchor has its CRL. Otherwise the
   * first certificate without one gives TSA_REVOCATION_INVALID (a CRL came but
   * failed a check) or TSA_REVOCATION_UNAVAILABLE (none came).
   */
  readonly problem: TsaErrorCode | null;
};

/**
 * The CRLs for `path` (the signer first, the anchor last, as
 * VerifiedTimeStamp.certificatePath gives it). Never throws. A failure only
 * when a CRL lists a certificate of the path (TSA_REVOKED) or the path does
 * not parse; missing CRLs are reported in `problem`, never by failing.
 */
export async function collectRevocation(
  path: readonly Uint8Array[],
  genTime: Date,
  options: RevocationOptions,
  deps: RevocationDeps,
): Promise<TsaResult<RevocationMaterial>> {
  const certificates = parseCertificates(path);
  if (certificates === null || certificates.length < 2) return tsaFailure("TSA_REVOCATION_INVALID");
  const crls: Uint8Array[] = [];
  let problem: TsaErrorCode | null = null;
  for (let i = 0; i < certificates.length - 1; i++) {
    const certificate = certificates[i]!;
    const issuer = certificates[i + 1]!;
    let found: Uint8Array | null = null;
    let code: TsaErrorCode = "TSA_REVOCATION_UNAVAILABLE";
    for (const url of crlUrlsOf(certificate)) {
      const der = await fetchCrl(url, options, deps);
      if (der === null) continue;
      const now = deps.now();
      const checked = await checkCrl(der, certificate, issuer, genTime, now, options.clockSkewMs);
      if (!checked.ok) {
        code = checked.error.code;
        continue;
      }
      if (checked.value) return tsaFailure("TSA_REVOKED");
      found = der;
      break;
    }
    if (found === null) problem ??= code;
    else crls.push(found);
  }
  return { ok: true, value: { crls, problem } };
}
