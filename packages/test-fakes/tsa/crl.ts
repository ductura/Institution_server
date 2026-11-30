import * as asn1js from "asn1js";
import * as pkijs from "pkijs";

import { createFakeClock, type FakeClock } from "../clock/index.ts";
import {
  FAKE_CRL_BASE,
  FAKE_CRL_INTERMEDIATE_URL,
  FAKE_CRL_ROOT_URL,
  type TestCertificate,
  type TestKeyPair,
  type TestPki,
} from "./pki.ts";

// The fake CRL server of the fake TSA's PKI (ISTR-2 step 3, O-5 (b)): the
// worker stores the CRLs of the chain from the moment of the stamp, so a test
// needs a CA that publishes them. One mode per case the worker must tell apart:
// - valid: both CRLs signed by their issuers, nothing revoked;
// - revoked: the intermediate's CRL lists the valid TSA certificate;
// - unavailable: every request gets 503;
// - malformed: 200 with bytes that are not DER;
// - wrong-signer: the intermediate's CRL is signed by a key that is not the intermediate's;
// - stale: both CRLs had their nextUpdate a day before now;
// - delta: the intermediate's CRL is a delta CRL (deltaCRLIndicator) that does
//   not list the TSA certificate, which its base CRL would.
// Every CRL is made once, when the server is created; nothing is on disk.
export const FAKE_CRL_MODES = [
  "valid",
  "revoked",
  "unavailable",
  "malformed",
  "wrong-signer",
  "stale",
  "delta",
] as const;

export type FakeCrlMode = (typeof FAKE_CRL_MODES)[number];

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export type TestCrlSpec = {
  /** Name on the CRL; its key signs unless `signingKey` is given. */
  readonly issuer: TestCertificate;
  readonly revoked?: readonly TestCertificate[];
  readonly thisUpdate: Date;
  readonly nextUpdate: Date;
  readonly signingKey?: TestKeyPair["privateKey"];
  /** Marks the CRL as a delta CRL (deltaCRLIndicator, critical, base CRL number 1). */
  readonly delta?: boolean;
  /** Further CRL extensions, after the delta indicator. */
  readonly extensions?: readonly pkijs.Extension[];
};

/** DER of a CRL v2 (RFC 5280 §5) over `spec`. */
export async function issueTestCrl(spec: TestCrlSpec): Promise<Uint8Array> {
  const revoked = spec.revoked ?? [];
  const crl = new pkijs.CertificateRevocationList({
    version: 1,
    issuer: spec.issuer.certificate.subject,
    thisUpdate: new pkijs.Time({ type: 0, value: spec.thisUpdate }),
    nextUpdate: new pkijs.Time({ type: 0, value: spec.nextUpdate }),
    ...(revoked.length === 0
      ? {}
      : {
          revokedCertificates: revoked.map(
            (c) =>
              new pkijs.RevokedCertificate({
                userCertificate: new asn1js.Integer({
                  valueHex: new Uint8Array(c.certificate.serialNumber.valueBlock.valueHexView)
                    .buffer,
                }),
                revocationDate: new pkijs.Time({ type: 0, value: spec.thisUpdate }),
              }),
          ),
        }),
  });
  const extensions = [
    ...(spec.delta
      ? [
          new pkijs.Extension({
            extnID: "2.5.29.27",
            critical: true,
            extnValue: new asn1js.Integer({ value: 1 }).toBER(false),
          }),
        ]
      : []),
    ...(spec.extensions ?? []),
  ];
  if (extensions.length > 0) crl.crlExtensions = new pkijs.Extensions({ extensions });
  await crl.sign(spec.signingKey ?? spec.issuer.keys.privateKey, "SHA-256");
  return new Uint8Array(crl.toSchema(true).toBER(false));
}

export type FakeCrlServerOptions = {
  readonly mode: FakeCrlMode;
  readonly pki: TestPki;
  /** Times of the CRLs; default a new fake clock. */
  readonly clock?: FakeClock;
};

export type FakeCrlServer = {
  readonly mode: FakeCrlMode;
  /** Every URL asked, in order. */
  readonly requests: readonly string[];
  readonly fetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
};

export async function createFakeCrlServer(options: FakeCrlServerOptions): Promise<FakeCrlServer> {
  const { mode, pki } = options;
  if (!(FAKE_CRL_MODES as readonly string[]).includes(mode))
    throw new Error(`fake CRL mode must be one of ${FAKE_CRL_MODES.join(", ")}: ${mode}`);
  const now = (options.clock ?? createFakeClock()).now().getTime();
  const times =
    mode === "stale"
      ? { thisUpdate: new Date(now - 8 * DAY_MS), nextUpdate: new Date(now - DAY_MS) }
      : { thisUpdate: new Date(now - HOUR_MS), nextUpdate: new Date(now + 7 * DAY_MS) };
  const crls = new Map<string, Uint8Array>([
    [FAKE_CRL_ROOT_URL, await issueTestCrl({ issuer: pki.root, ...times })],
    [
      FAKE_CRL_INTERMEDIATE_URL,
      await issueTestCrl({
        issuer: pki.intermediate,
        ...times,
        ...(mode === "revoked" ? { revoked: [pki.tsa] } : {}),
        ...(mode === "wrong-signer" ? { signingKey: pki.foreignRoot.keys.privateKey } : {}),
        ...(mode === "delta" ? { delta: true } : {}),
      }),
    ],
  ]);
  const requests: string[] = [];
  return {
    mode,
    requests,
    async fetch(input, init) {
      const request = new Request(input, init);
      requests.push(request.url);
      const crl = crls.get(request.url);
      if (crl === undefined || mode === "unavailable") return new Response(null, { status: 503 });
      const body = mode === "malformed" ? new Uint8Array([0x30, 0x82, 0xff, 0xff]) : crl;
      return new Response(new Uint8Array(body).buffer, {
        status: 200,
        headers: { "content-type": "application/pkix-crl" },
      });
    },
  };
}

type FakeFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** One fetch for the worker: CRL URLs go to `crl`, everything else to `tsa`. */
export function fakeTsaNetwork(tsa: { fetch: FakeFetch }, crl: { fetch: FakeFetch }): FakeFetch {
  return (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(FAKE_CRL_BASE) ? crl.fetch(input, init) : tsa.fetch(input, init);
  };
}
