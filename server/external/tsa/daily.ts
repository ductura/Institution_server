import { PINNED_TSA_ANCHORS, type PinnedTsaAnchor } from "./anchors.ts";
import { stampWithTsa, type TsaClientDeps } from "./client.ts";
import type { TsaConfig } from "./config.ts";
import { tsaFailure, type TsaErrorCode, type TsaResult } from "./errors.ts";
import { collectRevocation } from "./revocation.ts";
import { parseCertificates, type TrustMaterial } from "./verify.ts";

// The time stamper of the daily checkpoint job (ISTR-2 step 3). For one
// SHA-256 digest it calls every configured TSA independently, with retries and
// a new nonce per attempt (O-4 (a)), verifies each response against the
// pinned root of that TSA (O-3 (a)) and collects the CRLs of the verified
// chain right away (O-5 (b)). The result per TSA is the shape the worker's
// port in server/evidence/daily-root (DailyTimeStamper) asks for: the two
// areas do not import each other, the composition root passes this function.

export type DailyTimeStampOutcome =
  | {
      readonly tsaId: string;
      readonly attempts: number;
      readonly ok: true;
      /** TimeStampResp exactly as received: the `.tsr`. */
      readonly tsr: Uint8Array;
      /** DER of the signer certificate, then the path up to and including the anchor. */
      readonly certificates: readonly Uint8Array[];
      /** One CRL per certificate of the path that has one, exactly as received. */
      readonly crls: readonly Uint8Array[];
      /** Null when every certificate except the anchor has its CRL; otherwise a TSA_REVOCATION_* code. */
      readonly revocationProblem: TsaErrorCode | null;
    }
  | {
      readonly tsaId: string;
      readonly attempts: number;
      readonly ok: false;
      readonly code: TsaErrorCode;
    };

/**
 * `signal` is the job's: once it aborts, every request ends and no further
 * attempt waits. `tsaIds`, when given, are the only configured TSAs called
 * (a retry asks only the TSAs whose stamp is missing); absent, every one.
 */
export type DailyTimeStamper = (
  digest: Uint8Array,
  signal: AbortSignal,
  tsaIds?: readonly string[],
) => Promise<readonly DailyTimeStampOutcome[]>;

/** Resolves when `signal` aborts; never rejects. */
function whenAborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

/** `deps` whose requests and waits also end when `signal` aborts. */
function boundTo(deps: TsaClientDeps, signal: AbortSignal): TsaClientDeps {
  const timeout = deps.timeout ?? ((ms: number) => AbortSignal.timeout(ms));
  return {
    ...deps,
    timeout: (ms) => AbortSignal.any([signal, timeout(ms)]),
    sleep: (ms) =>
      signal.aborted ? Promise.resolve() : Promise.race([deps.sleep(ms), whenAborted(signal)]),
  };
}

/** Trust material per TSA id from the pinned roots; TSA_ANCHORS_INVALID if one does not parse. */
export function pinnedTrustMaterial(
  anchors: readonly PinnedTsaAnchor[] = PINNED_TSA_ANCHORS,
): TsaResult<Record<string, TrustMaterial>> {
  const out: Record<string, TrustMaterial> = {};
  for (const anchor of anchors) {
    const der = /^(?:[0-9a-f]{2})+$/u.test(anchor.derHex)
      ? Buffer.from(anchor.derHex, "hex")
      : null;
    const parsed = der === null ? null : parseCertificates([new Uint8Array(der)]);
    if (parsed === null || Object.hasOwn(out, anchor.tsaId))
      return tsaFailure("TSA_ANCHORS_INVALID");
    out[anchor.tsaId] = { anchors: parsed };
  }
  return { ok: true, value: out };
}

/**
 * The stamper for the worker. A response whose chain a CRL revokes counts as
 * no stamp (TSA_REVOKED); a stamp whose CRLs could not all be had is still a
 * stamp, with the reason in `revocationProblem`. Never throws for anything a
 * TSA or a CRL server sends.
 */
export function createDailyTimeStamper(
  config: TsaConfig,
  trustByTsa: Readonly<Record<string, TrustMaterial>>,
  deps: TsaClientDeps,
): DailyTimeStamper {
  return async (digest, signal, tsaIds) => {
    const bound = boundTo(deps, signal);
    const endpoints =
      tsaIds === undefined ? config.tsas : config.tsas.filter(({ id }) => tsaIds.includes(id));
    // Each TSA on its own: the CRLs of one TSA's stamp are fetched as soon as
    // that stamp is in, not after the retries of a slower TSA, which would
    // leave the bounded job no time for them (EVID-ZIG-PREDAJE).
    return Promise.all(
      endpoints.map(async (endpoint): Promise<DailyTimeStampOutcome> => {
        const trust = Object.hasOwn(trustByTsa, endpoint.id) ? trustByTsa[endpoint.id] : undefined;
        const { tsaId, attempts, result } = await stampWithTsa(
          endpoint,
          digest,
          trust,
          config,
          bound,
        );
        if (!result.ok) return { tsaId, attempts, ok: false, code: result.error.code };
        const stamp = result.value;
        const timeoutMs = endpoint.timeoutMs;
        const revocation = await collectRevocation(
          stamp.certificatePath,
          stamp.genTime,
          { timeoutMs, clockSkewMs: config.clockSkewMs },
          bound,
        );
        if (!revocation.ok) return { tsaId, attempts, ok: false, code: revocation.error.code };
        return {
          tsaId,
          attempts,
          ok: true,
          tsr: stamp.der,
          certificates: stamp.certificatePath,
          crls: revocation.value.crls,
          revocationProblem: revocation.value.problem,
        };
      }),
    );
  };
}
