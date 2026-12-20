/**
 * The platform's key set (JWKS) with a cache: fetched again at most once a
 * minute, a fetched set trusted for at most ten minutes, concurrent requests
 * share one fetch. The address comes from the registration, never from a
 * token (`jku` is refused in `jws.ts`), and it must be https.
 */
import { createPublicKey, type KeyObject } from "node:crypto";

import { Lti13Error } from "./errors.ts";
import type { PlatformKeySource } from "./jws.ts";

export const JWKS_MIN_REFRESH_MS = 60_000;
export const JWKS_MAX_AGE_MS = 600_000;
export const MAX_JWKS_BYTES = 256 * 1024;
export const PLATFORM_TIMEOUT_MS = 10_000;

type Jwk = Record<string, unknown>;

function usable(jwk: unknown): jwk is Jwk {
  if (typeof jwk !== "object" || jwk === null || Array.isArray(jwk)) return false;
  const j = jwk as Jwk;
  return (
    j.kty === "RSA" &&
    (j.use === undefined || j.use === "sig") &&
    (j.alg === undefined || j.alg === "RS256") &&
    (j.key_ops === undefined || (Array.isArray(j.key_ops) && j.key_ops.includes("verify")))
  );
}

/** Picks the one key for a `kid`, or the only usable key when no `kid` is sent. */
export function selectPlatformKey(
  keys: readonly unknown[],
  kid: string | undefined,
): KeyObject | undefined {
  const found = keys.filter(
    (k): k is Jwk => usable(k) && (kid === undefined || (k as Jwk).kid === kid),
  );
  if (found.length !== 1) return undefined;
  const { kty, n, e } = found[0] as Jwk;
  try {
    return createPublicKey({ key: { kty, n, e } as never, format: "jwk" });
  } catch {
    return undefined;
  }
}

export type FetchLike = typeof fetch;

/** Reads a response body up to `limit` bytes; throws when it is longer. */
export async function readLimited(response: Response, limit: number): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) throw new Lti13Error("platform_unavailable");
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new Lti13Error("platform_unavailable");
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString("utf8");
}

export type PlatformKeySourceOptions = {
  jwksUri: string;
  fetchImpl?: FetchLike;
  nowMs?: () => number;
};

export function createPlatformKeySource(options: PlatformKeySourceOptions): PlatformKeySource {
  const fetchImpl = options.fetchImpl ?? fetch;
  const nowMs = options.nowMs ?? Date.now;
  let keys: readonly unknown[] | undefined;
  let fetchedAt = -Infinity;
  let attemptedAt = -Infinity;
  let pending: Promise<readonly unknown[]> | undefined;

  async function load(): Promise<readonly unknown[]> {
    let response: Response;
    try {
      response = await fetchImpl(options.jwksUri, {
        redirect: "error",
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(PLATFORM_TIMEOUT_MS),
      });
    } catch {
      throw new Lti13Error("platform_unavailable");
    }
    if (!response.ok) throw new Lti13Error("platform_unavailable");
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readLimited(response, MAX_JWKS_BYTES));
    } catch (error) {
      throw error instanceof Lti13Error ? error : new Lti13Error("platform_unavailable");
    }
    const list = (parsed as { keys?: unknown } | null)?.keys;
    if (!Array.isArray(list)) throw new Lti13Error("platform_unavailable");
    return list;
  }

  function refresh(): Promise<readonly unknown[]> {
    pending ??= load()
      .then((fresh) => {
        keys = fresh;
        fetchedAt = nowMs();
        return fresh;
      })
      .finally(() => {
        attemptedAt = nowMs();
        pending = undefined;
      });
    return pending;
  }

  return {
    async key(kid) {
      if (keys === undefined || nowMs() - fetchedAt >= JWKS_MAX_AGE_MS) {
        if (nowMs() - attemptedAt < JWKS_MIN_REFRESH_MS && pending === undefined)
          throw new Lti13Error("key_set");
        await refresh();
      }
      const found = selectPlatformKey(keys ?? [], kid);
      if (found || nowMs() - attemptedAt < JWKS_MIN_REFRESH_MS) return found;
      return selectPlatformKey(await refresh(), kid);
    },
  };
}
