// The connections of the cloud import in memory (F4-PM2-R21-SRV, M8.11; D-198
// t. 1): the started consents (state, PKCE verifier, return path) and the
// access tokens, each bound to the hash of the session token and the
// provider. Nothing is written to the database, a file or a log, and nothing
// goes to the browser; a restart forgets every connection, so the student
// connects again. A consent is used once and lives 10 minutes; a token lives
// as the provider says, at most an hour. Both maps are bounded: an expired
// entry goes first, then the oldest.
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
  /** The consent of `state`, at most once; undefined when unknown or expired. */
  takeConnect(state: string, now: number): PendingConnect | undefined;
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
};

/** The longest a token is kept, whatever the provider says. */
export const MAX_TOKEN_LIFETIME_MS = 60 * 60 * 1000;
export const MAX_PENDING_CONNECTS = 10_000;
export const MAX_TOKENS = 10_000;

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
  const tokens = new Map<string, { readonly accessToken: string; readonly expiresAt: number }>();
  const keyOf = (sessionKey: string, provider: CloudProvider) => `${provider} ${sessionKey}`;
  return {
    startConnect(state, entry, now) {
      bounded(pending, limits.pending ?? MAX_PENDING_CONNECTS, now);
      pending.set(state, entry);
    },
    takeConnect(state, now) {
      const entry = pending.get(state);
      pending.delete(state);
      return entry !== undefined && entry.expiresAt > now ? entry : undefined;
    },
    putToken(sessionKey, provider, accessToken, expiresAt, now) {
      const key = keyOf(sessionKey, provider);
      tokens.delete(key);
      bounded(tokens, limits.tokens ?? MAX_TOKENS, now);
      tokens.set(key, { accessToken, expiresAt: Math.min(expiresAt, now + MAX_TOKEN_LIFETIME_MS) });
    },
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
    dropToken(sessionKey, provider) {
      const key = keyOf(sessionKey, provider);
      const entry = tokens.get(key);
      tokens.delete(key);
      return entry?.accessToken;
    },
  };
}
