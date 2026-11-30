// The connections of the cloud import in memory (F4-PM2-R21-SRV, M8.11; D-198
// t. 1): the started consents (state, PKCE verifier, return path) and the
// access tokens, each bound to the hash of the session token and the
// provider. Nothing is written to the database, a file or a log, and nothing
// goes to the browser; a restart forgets every connection, so the student
// connects again. A consent is used once and lives 10 minutes; a token lives
// as the provider says, at most an hour. A taken consent stays in flight while
// its code is exchanged, at most a minute; a disconnect cancels every started
// and in-flight consent of the session and provider, so an exchange that ends
// after it stores nothing. Every map is bounded: an expired entry goes first,
// then the oldest.
import type { CloudProvider } from "../../external/cloud-drive/index.ts";

export type PendingConnect = {
  readonly sessionKey: string;
  readonly provider: CloudProvider;
  readonly codeVerifier: string;
  readonly returnPath: string;
  readonly expiresAt: number;
};

export type CloudSessionStore = {
  startConnect(state: string, entry: PendingConnect, now: number): void;
  /**
   * The consent of `state`, at most once; undefined when unknown or expired.
   * It stays in flight until finishConnect or a disconnect.
   */
  takeConnect(state: string, now: number): PendingConnect | undefined;
  /**
   * Stores the token of the in-flight consent of `state`; false, and nothing
   * stored, when a disconnect cancelled it or it is no longer in flight.
   */
  finishConnect(state: string, accessToken: string, expiresAt: number, now: number): boolean;
  putToken(
    sessionKey: string,
    provider: CloudProvider,
    accessToken: string,
    expiresAt: number,
    now: number,
  ): void;
  token(sessionKey: string, provider: CloudProvider, now: number): string | undefined;
  /** Forgets the token and gives it back, so the caller can revoke it. */
  dropToken(sessionKey: string, provider: CloudProvider): string | undefined;
  /**
   * The user ends access: cancels every started and in-flight consent of the
   * session and provider, forgets the token and gives it back.
   */
  disconnect(sessionKey: string, provider: CloudProvider): string | undefined;
};

/** The longest a token is kept, whatever the provider says. */
export const MAX_TOKEN_LIFETIME_MS = 60 * 60 * 1000;
export const MAX_PENDING_CONNECTS = 10_000;
export const MAX_TOKENS = 10_000;
/** The longest a taken consent waits for its code exchange (the provider call times out at 15 s). */
export const IN_FLIGHT_LIFETIME_MS = 60_000;

type Expiring = { readonly expiresAt: number };

function bounded<T extends Expiring>(map: Map<string, T>, max: number, now: number): void {
  if (map.size < max) return;
  for (const [key, value] of map) if (value.expiresAt <= now) map.delete(key);
  while (map.size >= max) {
    const oldest = map.keys().next();
    if (oldest.done === true) return;
    map.delete(oldest.value);
  }
}

export function createCloudSessionStore(
  limits: { pending?: number; tokens?: number } = {},
): CloudSessionStore {
  const pending = new Map<string, PendingConnect>();
  const inFlight = new Map<
    string,
    { readonly sessionKey: string; readonly provider: CloudProvider; readonly expiresAt: number }
  >();
  const tokens = new Map<string, { readonly accessToken: string; readonly expiresAt: number }>();
  const keyOf = (sessionKey: string, provider: CloudProvider) => `${provider} ${sessionKey}`;
  const putToken = (
    sessionKey: string,
    provider: CloudProvider,
    accessToken: string,
    expiresAt: number,
    now: number,
  ): void => {
    const key = keyOf(sessionKey, provider);
    tokens.delete(key);
    bounded(tokens, limits.tokens ?? MAX_TOKENS, now);
    tokens.set(key, { accessToken, expiresAt: Math.min(expiresAt, now + MAX_TOKEN_LIFETIME_MS) });
  };
  const dropToken = (sessionKey: string, provider: CloudProvider): string | undefined => {
    const key = keyOf(sessionKey, provider);
    const entry = tokens.get(key);
    tokens.delete(key);
    return entry?.accessToken;
  };
  return {
    startConnect(state, entry, now) {
      bounded(pending, limits.pending ?? MAX_PENDING_CONNECTS, now);
      pending.set(state, entry);
    },
    takeConnect(state, now) {
      const entry = pending.get(state);
      pending.delete(state);
      if (entry === undefined || entry.expiresAt <= now) return undefined;
      inFlight.delete(state);
      bounded(inFlight, limits.pending ?? MAX_PENDING_CONNECTS, now);
      inFlight.set(state, {
        sessionKey: entry.sessionKey,
        provider: entry.provider,
        expiresAt: now + IN_FLIGHT_LIFETIME_MS,
      });
      return entry;
    },
    finishConnect(state, accessToken, expiresAt, now) {
      const entry = inFlight.get(state);
      inFlight.delete(state);
      if (entry === undefined || entry.expiresAt <= now) return false;
      putToken(entry.sessionKey, entry.provider, accessToken, expiresAt, now);
      return true;
    },
    putToken,
    token(sessionKey, provider, now) {
      const key = keyOf(sessionKey, provider);
      const entry = tokens.get(key);
      if (entry === undefined) return undefined;
      if (entry.expiresAt <= now) {
        tokens.delete(key);
        return undefined;
      }
      return entry.accessToken;
    },
    dropToken,
    disconnect(sessionKey, provider) {
      const same = (entry: { sessionKey: string; provider: CloudProvider }) =>
        entry.sessionKey === sessionKey && entry.provider === provider;
      for (const [state, entry] of pending) if (same(entry)) pending.delete(state);
      for (const [state, entry] of inFlight) if (same(entry)) inFlight.delete(state);
      return dropToken(sessionKey, provider);
    },
  };
}
