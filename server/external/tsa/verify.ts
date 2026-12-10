import * as asn1js from "asn1js";
import * as pkijs from "pkijs";

import { tsaFailure, type TsaErrorCode, type TsaResult } from "./errors.ts";
import { isDigest } from "./request.ts";
import {
  ESS_HASHES,
  OID_EXT_KEY_USAGE,
  OID_SHA256,
  OID_SIGNING_CERTIFICATE_V2,
  OID_SUBJECT_KEY_IDENTIFIER,
  OID_TIME_STAMPING,
  OID_TST_INFO,
} from "./oids.ts";

// Check of a TimeStampResp (RFC 3161 §2.4.2) for ISTR-2 step 1, in the order of
// docs/plan/ISTR-2-TSA.md §4 step 1: status, imprint algorithm and value,
// nonce, genTime, the signer certificate (ESSCertIDv2, validity at genTime,
// EKU timeStamping), the CMS signature and the chain to a pinned anchor at
// genTime. Every expected failure is a result with a reason code; nothing a
// TSA sends can make this function throw. No network: the chain is built only
// from the response, `extraCertificates` and `anchors`.

export type TimeStampExpectation = {
  /** The 32-byte SHA-256 digest that was sent. */
  readonly digest: Uint8Array;
  /** The nonce of this attempt, exactly as newNonce returned it. */
  readonly nonce: Uint8Array;
  /** genTime must lie in [notBefore, notAfter]. */
  readonly notBefore: Date;
  readonly notAfter: Date;
};

export type TrustMaterial = {
  /** Pinned root certificates (O-3 (a)). */
  readonly anchors: readonly pkijs.Certificate[];
  /** Stored intermediates for an offline check (O-5 (b)); default none. */
  readonly extraCertificates?: readonly pkijs.Certificate[];
};

export type VerifiedTimeStamp = {
  /** The response exactly as received: the bytes step 3 stores as `.tsr`. */
  readonly der: Uint8Array;
  readonly genTime: Date;
  /** TSTInfo.serialNumber, lower-case hex. */
  readonly serialNumber: string;
  readonly policy: string;
  /** DER of the TSA certificate that signed, then the path up to the anchor. */
  readonly certificatePath: readonly Uint8Array[];
};

const fail = <T>(code: TsaErrorCode): TsaResult<T> => tsaFailure(code);

export function bytesOf(view: ArrayBuffer | ArrayBufferView): Uint8Array {
  return view instanceof ArrayBuffer
    ? new Uint8Array(view)
    : new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
}

export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

/** The magnitude of a DER INTEGER: leading zero bytes do not count. */
export function integerMagnitude(bytes: Uint8Array): Uint8Array {
  let start = 0;
  while (start < bytes.byteLength - 1 && bytes[start] === 0) start++;
  return bytes.subarray(start);
}

function toHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

/** Parse exactly one DER value, or null for anything else (trailing bytes too). */
export function parseOne(der: Uint8Array): asn1js.AsnType | null {
  if (der.byteLength === 0) return null;
  const asn = asn1js.fromBER(der);
  if (asn.offset === -1 || asn.offset !== der.byteLength) return null;
  return asn.result;
}

/** Deeper nesting than any TSA response or certificate has; it stops the walk early. */
const MAX_DER_DEPTH = 32;

/**
 * One value at `at` in the distinguished encoding (X.690 §10), and the same for
 * everything nested in it: the offset after it, or null. Lengths are definite
 * and minimal, INTEGER and ENUMERATED minimal, BOOLEAN 0x00 or 0xFF, a BIT
 * STRING has at most 7 unused bits and they are zero (§11.2.1), NULL is empty
 * (§8.8.2), an OBJECT IDENTIFIER has minimal subidentifiers (§8.19.2), universal
 * tag 0 is refused, and of the
 * universal types only SEQUENCE and SET are constructed (§10.2: a string, such
 * as the OCTET STRING of eContent, is primitive). BER allows other bytes for
 * the same content; asn1js reads them, so they would carry an accepted response.
 * Not checked: omitted DEFAULT values (§11.5), the order of SET OF (§11.6) and
 * the content of implicitly tagged primitive values.
 */
function derValue(bytes: Uint8Array, at: number, end: number, depth: number): number | null {
  const tag = bytes[at];
  const first = bytes[at + 1];
  if (depth > MAX_DER_DEPTH || tag === undefined || first === undefined || at + 2 > end)
    return null;
  // Tag numbers above 30 take more bytes; no TSA structure uses them.
  if ((tag & 0x1f) === 0x1f) return null;
  let length = first;
  let next = at + 2;
  if (first >= 0x80) {
    const count = first & 0x7f;
    // 0x80 alone is the indefinite length; more than 3 bytes is not a response.
    if (count === 0 || count > 3 || bytes[next] === 0) return null;
    length = 0;
    for (let i = 0; i < count; i++) length = length * 256 + (bytes[next + i] ?? 0);
    if (length < 0x80) return null;
    next += count;
  }
  const stop = next + length;
  if (stop > end) return null;
  if (tag & 0x20) {
    if ((tag & 0xc0) === 0 && tag !== 0x30 && tag !== 0x31) return null;
    for (let inner = next; inner < stop;) {
      const after = derValue(bytes, inner, stop, depth + 1);
      if (after === null) return null;
      inner = after;
    }
    return stop;
  }
  const lead = bytes[next] ?? 0;
  const second = bytes[next + 1] ?? 0;
  if (tag === 0x02 || tag === 0x0a) {
    if (length === 0) return null;
    if (length > 1 && ((lead === 0 && second < 0x80) || (lead === 0xff && second >= 0x80)))
      return null;
  }
  if (tag === 0x01 && (length !== 1 || (lead !== 0 && lead !== 0xff))) return null;
  if (tag === 0x03) {
    if (length === 0 || lead > 7 || (length === 1 && lead !== 0)) return null;
    if (((bytes[stop - 1] ?? 0) & ((1 << lead) - 1)) !== 0) return null;
  }
  // Universal tag 0 is the end-of-contents of the indefinite length only (§8.1.5).
  if (tag === 0x00) return null;
  if (tag === 0x05 && length !== 0) return null;
  // OBJECT IDENTIFIER and RELATIVE-OID: each subidentifier in the fewest bytes
  // (§8.19.2: no leading 0x80), and the last byte ends one.
  if (tag === 0x06 || tag === 0x0d) {
    if (length === 0 || ((bytes[stop - 1] ?? 0) & 0x80) !== 0) return null;
    for (let i = next; i < stop; i++)
      if (bytes[i] === 0x80 && (i === next || ((bytes[i - 1] ?? 0) & 0x80) === 0)) return null;
  }
  return stop;
}

/** Exactly one value in the distinguished encoding, nothing after it. */
export function strictDer(bytes: Uint8Array): boolean {
  return derValue(bytes, 0, bytes.byteLength, 0) === bytes.byteLength;
}

export function attempt<T>(build: () => T): T | null {
  try {
    return build();
  } catch {
    return null;
  }
}

export async function attemptAsync<T>(build: () => Promise<T>): Promise<T | null> {
  try {
    return await build();
  } catch {
    return null;
  }
}

/** Certificates from DER bytes; null if any of them does not parse. */
export function parseCertificates(ders: readonly Uint8Array[]): pkijs.Certificate[] | null {
  const out: pkijs.Certificate[] = [];
  for (const der of ders) {
    const asn = parseOne(der);
    const certificate = asn === null ? null : attempt(() => new pkijs.Certificate({ schema: asn }));
    if (certificate === null) return null;
    out.push(certificate);
  }
  return out;
}

const PEM_BLOCK =
  /-----BEGIN CERTIFICATE-----\r?\n([A-Za-z0-9+/=\r\n]+?)-----END CERTIFICATE-----/gu;

/** Trust anchors from PEM text (O-3 (a): pinned in the repository). */
export function parseAnchorsPem(pem: string): TsaResult<pkijs.Certificate[]> {
  const ders = [...pem.matchAll(PEM_BLOCK)].map(
    (m) => new Uint8Array(Buffer.from((m[1] ?? "").replace(/\s+/gu, ""), "base64")),
  );
  const rest = pem.replace(PEM_BLOCK, "").trim();
  if (ders.length === 0 || rest !== "") return fail("TSA_ANCHORS_INVALID");
  const certificates = parseCertificates(ders);
  return certificates === null ? fail("TSA_ANCHORS_INVALID") : { ok: true, value: certificates };
}

function certificateDer(certificate: pkijs.Certificate): Uint8Array {
  return new Uint8Array(certificate.toSchema().toBER(false));
}

function findSigner(
  signerInfo: pkijs.SignerInfo,
  certificates: readonly pkijs.Certificate[],
): pkijs.Certificate | null {
  const { sid } = signerInfo;
  if (sid instanceof pkijs.IssuerAndSerialNumber)
    return (
      certificates.find(
        (c) => c.issuer.isEqual(sid.issuer) && c.serialNumber.isEqual(sid.serialNumber),
      ) ?? null
    );
  // [0] SubjectKeyIdentifier
  if (!(sid instanceof asn1js.Primitive)) return null;
  const keyId = bytesOf(sid.valueBlock.valueHexView);
  if (keyId.byteLength === 0) return null;
  return (
    certificates.find((c) => {
      const extension = c.extensions?.find((e) => e.extnID === OID_SUBJECT_KEY_IDENTIFIER);
      const value = extension?.parsedValue as asn1js.OctetString | undefined;
      return value !== undefined && equalBytes(bytesOf(value.valueBlock.valueHexView), keyId);
    }) ?? null
  );
}

/** RFC 5035: the first ESSCertIDv2 of SigningCertificateV2 must hash the signer certificate. */
async function essCertIdMatches(
  signerInfo: pkijs.SignerInfo,
  signerDer: Uint8Array,
): Promise<boolean> {
  const attribute = signerInfo.signedAttrs?.attributes.find(
    (a) => a.type === OID_SIGNING_CERTIFICATE_V2,
  );
  if (!attribute || attribute.values.length !== 1) return false;
  const signingCertificate = attribute.values[0];
  if (!(signingCertificate instanceof asn1js.Sequence)) return false;
  const certs = signingCertificate.valueBlock.value[0];
  if (!(certs instanceof asn1js.Sequence)) return false;
  const first = certs.valueBlock.value[0];
  if (!(first instanceof asn1js.Sequence)) return false;
  const [head, second] = first.valueBlock.value;
  let hashOid = OID_SHA256;
  let certHash: asn1js.AsnType | undefined = head;
  if (head instanceof asn1js.Sequence) {
    const algorithm = attempt(() => new pkijs.AlgorithmIdentifier({ schema: head }));
    if (algorithm === null) return false;
    hashOid = algorithm.algorithmId;
    certHash = second;
  }
  const hashName = ESS_HASHES[hashOid];
  if (hashName === undefined || !(certHash instanceof asn1js.OctetString)) return false;
  const actual = new Uint8Array(await crypto.subtle.digest(hashName, new Uint8Array(signerDer)));
  return equalBytes(actual, bytesOf(certHash.valueBlock.valueHexView));
}

/** RFC 3161 §2.3: one critical EKU extension whose only purpose is timeStamping. */
function hasTimeStampingEku(certificate: pkijs.Certificate): boolean {
  const ekus = certificate.extensions?.filter((e) => e.extnID === OID_EXT_KEY_USAGE) ?? [];
  if (ekus.length !== 1) return false;
  const [eku] = ekus;
  if (!eku?.critical || !(eku.parsedValue instanceof pkijs.ExtKeyUsage)) return false;
  const purposes = eku.parsedValue.keyPurposes;
  return purposes.length === 1 && purposes[0] === OID_TIME_STAMPING;
}

const OID_CONTENT_TYPE = "1.2.840.113549.1.9.3";
const OID_MESSAGE_DIGEST = "1.2.840.113549.1.9.4";
const OID_RSA_ENCRYPTION = "1.2.840.113549.1.1.1";

function singleValue(signerInfo: pkijs.SignerInfo, type: string): asn1js.AsnType | null {
  const found = signerInfo.signedAttrs?.attributes.filter((a) => a.type === type) ?? [];
  const [attribute] = found;
  if (found.length !== 1 || !attribute || attribute.values.length !== 1) return null;
  return (attribute.values[0] as asn1js.AsnType | undefined) ?? null;
}

/**
 * RFC 5652 §5.4 and §5.6 over a TSTInfo: content-type is tSTInfo, message-digest
 * is the hash of eContent with the signer's digest algorithm (SHA-2 only), and
 * the signature covers the DER of the signed attributes. pkijs' own
 * SignedData.verify needs the time-stamped data itself for a TSTInfo, which
 * the port never has (only its digest), so the same steps run here.
 */
async function signatureValid(
  signedData: pkijs.SignedData,
  signerInfo: pkijs.SignerInfo,
  signer: pkijs.Certificate,
): Promise<boolean> {
  const contentType = singleValue(signerInfo, OID_CONTENT_TYPE);
  if (
    !(contentType instanceof asn1js.ObjectIdentifier) ||
    contentType.valueBlock.toString() !== OID_TST_INFO
  )
    return false;
  const messageDigest = singleValue(signerInfo, OID_MESSAGE_DIGEST);
  if (!(messageDigest instanceof asn1js.OctetString)) return false;
  const hashName = ESS_HASHES[signerInfo.digestAlgorithm.algorithmId];
  const eContent = signedData.encapContentInfo.eContent;
  if (hashName === undefined || !eContent || !signerInfo.signedAttrs) return false;
  const content = new Uint8Array(bytesOf(eContent.getValue()));
  const actual = new Uint8Array(await crypto.subtle.digest(hashName, content));
  if (!equalBytes(actual, bytesOf(messageDigest.valueBlock.valueHexView))) return false;
  const signed = signerInfo.signedAttrs.encodedValue;
  const engine = pkijs.getCrypto(true);
  return signerInfo.signatureAlgorithm.algorithmId === OID_RSA_ENCRYPTION
    ? engine.verifyWithPublicKey(
        signed,
        signerInfo.signature,
        signer.subjectPublicKeyInfo,
        signerInfo.signatureAlgorithm,
        hashName,
      )
    : engine.verifyWithPublicKey(
        signed,
        signerInfo.signature,
        signer.subjectPublicKeyInfo,
        signerInfo.signatureAlgorithm,
      );
}

function algorithmBytes(algorithm: pkijs.AlgorithmIdentifier): Uint8Array {
  return new Uint8Array(algorithm.toSchema().toBER(false));
}

/**
 * RFC 5280 §4.1.1.2 and §4.1.1.3 for the parts outside tbsCertificate, which
 * the issuer's signature does not cover: the outer algorithm equals the one in
 * tbsCertificate, the signature BIT STRING has no unused bits, and an ECDSA
 * signature inside it is strict DER. WebCrypto and pkijs ignore those bytes or
 * read them leniently, so another value would verify with other bytes.
 */
const OID_ECDSA_PREFIX = "1.2.840.10045.4.";

const OID_EC_PUBLIC_KEY = "1.2.840.10045.2.1";

/**
 * The group order n of each named curve WebCrypto verifies (SEC 2 §2.4.2,
 * §2.5.1, §2.6.1). r and s must lie in [1, n - 1] (SEC 1 §4.1.4): WebCrypto
 * reads a DER integer by its last bytes only, so a longer or larger one would
 * verify with other bytes.
 */
const CURVE_ORDERS: Readonly<Record<string, bigint>> = {
  "1.2.840.10045.3.1.7": 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n,
  "1.3.132.0.34":
    0xffffffffffffffffffffffffffffffffffffffffffffffffc7634d81f4372ddf581a0db248b0a77aecec196accc52973n,
  "1.3.132.0.35": BigInt(
    `0x01${"f".repeat(65)}a51868783bf2f966b7fcc0148f709a5d03bb5c9b8899c47aebb6fb71e91386409`,
  ),
};

/** The group order of an EC public key's named curve, or null for any other key. */
export function curveOrder(key: pkijs.PublicKeyInfo): bigint | null {
  if (key.algorithm.algorithmId !== OID_EC_PUBLIC_KEY) return null;
  const params = key.algorithm.algorithmParams as unknown;
  if (!(params instanceof asn1js.ObjectIdentifier)) return null;
  return CURVE_ORDERS[params.valueBlock.toString()] ?? null;
}

/** A DER length of one or two bytes, minimally encoded; null for anything else. */
function derLength(bytes: Uint8Array, at: number): { length: number; next: number } | null {
  const first = bytes[at];
  if (first === undefined) return null;
  if (first < 0x80) return { length: first, next: at + 1 };
  const second = bytes[at + 1];
  if (first !== 0x81 || second === undefined || second < 0x80) return null;
  return { length: second, next: at + 2 };
}

/**
 * One positive, minimally encoded DER INTEGER at `at` below `order`: the
 * offset after it, or null.
 */
function derPositiveInteger(
  bytes: Uint8Array,
  at: number,
  end: number,
  order: bigint,
): number | null {
  if (bytes[at] !== 0x02) return null;
  const header = derLength(bytes, at + 1);
  if (header === null || header.length === 0) return null;
  const next = header.next + header.length;
  if (next > end) return null;
  const lead = bytes[header.next] ?? 0;
  if (lead >= 0x80) return null;
  if (lead === 0 && (header.length === 1 || (bytes[header.next + 1] ?? 0) < 0x80)) return null;
  const value = BigInt(`0x${Buffer.from(bytes.subarray(header.next, next)).toString("hex")}`);
  return value >= 1n && value < order ? next : null;
}

/**
 * ECDSA-Sig-Value (RFC 3279 §2.2.3) in DER, read byte by byte: the SEQUENCE
 * tag 0x30, two INTEGER tags 0x02, minimal lengths and integers, values in
 * [1, n - 1] of the signing key's curve and nothing after them. A key of
 * another curve has no such check here, so its signature is refused.
 */
export function strictEcdsaSignature(bytes: Uint8Array, order: bigint | null): boolean {
  if (order === null || bytes[0] !== 0x30) return false;
  const header = derLength(bytes, 1);
  if (header === null || header.next + header.length !== bytes.byteLength) return false;
  const r = derPositiveInteger(bytes, header.next, bytes.byteLength, order);
  const s = r === null ? null : derPositiveInteger(bytes, r, bytes.byteLength, order);
  return s === bytes.byteLength;
}

/** Above every curve order: the DER form alone, for an anchor whose issuer is not in the path. */
const ANY_ORDER = 1n << 528n;

function canonicalSignatureBytes(
  certificate: pkijs.Certificate,
  issuer: pkijs.Certificate | null,
): boolean {
  const ecdsa =
    certificate.signatureAlgorithm.algorithmId.startsWith(OID_ECDSA_PREFIX) ||
    issuer?.subjectPublicKeyInfo.algorithm.algorithmId === OID_EC_PUBLIC_KEY;
  return (
    !ecdsa ||
    strictEcdsaSignature(
      bytesOf(certificate.signatureValue.valueBlock.valueHexView),
      issuer === null ? ANY_ORDER : curveOrder(issuer.subjectPublicKeyInfo),
    )
  );
}

/** The same strict form for the signer's signature over the signed attributes. */
function canonicalSignerSignature(
  signerInfo: pkijs.SignerInfo,
  signer: pkijs.Certificate,
): boolean {
  const ecdsa =
    signerInfo.signatureAlgorithm.algorithmId.startsWith(OID_ECDSA_PREFIX) ||
    signer.subjectPublicKeyInfo.algorithm.algorithmId === OID_EC_PUBLIC_KEY;
  return (
    !ecdsa ||
    strictEcdsaSignature(
      bytesOf(signerInfo.signature.valueBlock.valueHexView),
      curveOrder(signer.subjectPublicKeyInfo),
    )
  );
}

/**
 * `issuer` is the next certificate of the path, or for the last one, the
 * anchor, itself when self-issued and otherwise null: an anchor comes from the
 * trust material, not from the response.
 */
function canonicalCertificate(
  certificate: pkijs.Certificate,
  issuer: pkijs.Certificate | null,
): boolean {
  return (
    certificate.signatureValue.valueBlock.unusedBits === 0 &&
    canonicalSignatureBytes(certificate, issuer) &&
    equalBytes(
      algorithmBytes(certificate.signatureAlgorithm),
      algorithmBytes(certificate.signature),
    )
  );
}

function validAt(certificate: pkijs.Certificate, at: Date): boolean {
  return certificate.notBefore.value <= at && at <= certificate.notAfter.value;
}

type Token = {
  readonly signedData: pkijs.SignedData;
  readonly signerInfo: pkijs.SignerInfo;
  readonly tstInfo: pkijs.TSTInfo;
  readonly certificates: pkijs.Certificate[];
};

/** Status, then the token structure: SignedData with one signer over a TSTInfo v1. */
function readToken(der: Uint8Array): TsaResult<Token> {
  // The whole response, so the token and every certificate in it, in DER: one
  // content has one encoding, and a byte changed outside the signatures can no
  // longer pass as another reading of the same response.
  if (!strictDer(der)) return fail("TSA_MALFORMED");
  const asn = parseOne(der);
  const response = asn === null ? null : attempt(() => new pkijs.TimeStampResp({ schema: asn }));
  if (response === null) return fail("TSA_MALFORMED");
  const { status } = response.status;
  if (status !== pkijs.PKIStatus.granted && status !== pkijs.PKIStatus.grantedWithMods)
    return fail("TSA_REJECTED");
  const token = response.timeStampToken;
  if (!token || token.contentType !== pkijs.ContentInfo.SIGNED_DATA) return fail("TSA_MALFORMED");
  const signedData = attempt(() => new pkijs.SignedData({ schema: token.content }));
  if (signedData === null || signedData.signerInfos.length !== 1) return fail("TSA_MALFORMED");
  const [signerInfo] = signedData.signerInfos;
  const { eContentType, eContent } = signedData.encapContentInfo;
  if (!signerInfo || eContentType !== OID_TST_INFO || !eContent) return fail("TSA_MALFORMED");
  // RFC 5652 §5.1: digestAlgorithms lists the signer's digest algorithm. It is
  // outside the signature, so it must at least agree with the signed one.
  const digestOid = signerInfo.digestAlgorithm.algorithmId;
  if (!signedData.digestAlgorithms.some((a) => a.algorithmId === digestOid))
    return fail("TSA_MALFORMED");
  const content = attempt(() => bytesOf(eContent.getValue()));
  const tstAsn = content === null || !strictDer(content) ? null : parseOne(content);
  const tstInfo = tstAsn === null ? null : attempt(() => new pkijs.TSTInfo({ schema: tstAsn }));
  if (tstInfo === null || tstInfo.version !== 1) return fail("TSA_MALFORMED");
  const certificates = (signedData.certificates ?? []).filter(
    (c): c is pkijs.Certificate => c instanceof pkijs.Certificate,
  );
  return { ok: true, value: { signedData, signerInfo, tstInfo, certificates } };
}

/**
 * Checks `der` against what was asked and the trust material. Returns the
 * verified time stamp or the first failed check; never throws for any input.
 * A structure pkijs or asn1js cannot handle at any later step (for example a
 * certificate whose date does not convert) is TSA_MALFORMED.
 */
export async function verifyTimeStampResponse(
  der: Uint8Array,
  expectation: TimeStampExpectation,
  trust: TrustMaterial,
): Promise<TsaResult<VerifiedTimeStamp>> {
  try {
    return await verifyChecked(der, expectation, trust);
  } catch {
    return fail("TSA_MALFORMED");
  }
}

async function verifyChecked(
  der: Uint8Array,
  expectation: TimeStampExpectation,
  trust: TrustMaterial,
): Promise<TsaResult<VerifiedTimeStamp>> {
  if (!isDigest(expectation.digest)) return fail("TSA_DIGEST_INVALID");
  const read = readToken(der);
  if (!read.ok) return read;
  const { signedData, signerInfo, tstInfo, certificates } = read.value;

  const imprint = tstInfo.messageImprint;
  if (imprint.hashAlgorithm.algorithmId !== OID_SHA256) return fail("TSA_IMPRINT_ALGORITHM");
  if (!equalBytes(bytesOf(imprint.hashedMessage.valueBlock.valueHexView), expectation.digest))
    return fail("TSA_IMPRINT_MISMATCH");

  const nonce = tstInfo.nonce ? bytesOf(tstInfo.nonce.valueBlock.valueHexView) : null;
  if (nonce === null || !equalBytes(integerMagnitude(nonce), integerMagnitude(expectation.nonce)))
    return fail("TSA_NONCE_MISMATCH");

  const { genTime } = tstInfo;
  if (
    !(genTime instanceof Date) ||
    Number.isNaN(genTime.getTime()) ||
    genTime < expectation.notBefore ||
    genTime > expectation.notAfter
  )
    return fail("TSA_GEN_TIME");

  const signer = findSigner(signerInfo, certificates);
  if (signer === null) return fail("TSA_SIGNER_CERTIFICATE_MISSING");
  const signerDer = certificateDer(signer);
  if (!(await attemptAsync(() => essCertIdMatches(signerInfo, signerDer))))
    return fail("TSA_ESS_CERT_ID");
  if (!validAt(signer, genTime)) return fail("TSA_CERTIFICATE_EXPIRED");
  if (!hasTimeStampingEku(signer)) return fail("TSA_EKU");

  if (
    !canonicalSignerSignature(signerInfo, signer) ||
    (await attemptAsync(() => signatureValid(signedData, signerInfo, signer))) !== true
  )
    return fail("TSA_SIGNATURE");

  if (trust.anchors.length === 0) return fail("TSA_ANCHORS_INVALID");
  const others = [...certificates, ...(trust.extraCertificates ?? [])].filter(
    (c) => !equalBytes(certificateDer(c), signerDer),
  );
  const engine = new pkijs.CertificateChainValidationEngine({
    trustedCerts: [...trust.anchors],
    // The engine takes the last certificate as the end entity.
    certs: [...others, signer],
    checkDate: genTime,
  });
  const chain = await attemptAsync(() => engine.verify());
  const path = chain?.certificatePath ?? [];
  const leaf = path[0];
  if (
    chain?.result !== true ||
    path.length < 2 ||
    !leaf ||
    !equalBytes(certificateDer(leaf), signerDer) ||
    !path.every((certificate, i) =>
      canonicalCertificate(
        certificate,
        path[i + 1] ?? (certificate.issuer.isEqual(certificate.subject) ? certificate : null),
      ),
    )
  )
    return fail("TSA_CHAIN");

  return {
    ok: true,
    value: {
      // A copy that owns exactly these bytes, also when `der` is a pooled Buffer.
      der: new Uint8Array(der),
      genTime,
      serialNumber: toHex(integerMagnitude(bytesOf(tstInfo.serialNumber.valueBlock.valueHexView))),
      policy: tstInfo.policy,
      certificatePath: path.map(certificateDer),
    },
  };
}
