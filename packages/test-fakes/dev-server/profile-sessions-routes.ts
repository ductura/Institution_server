// POST-SRV-MOJE-SESIJE (Ductus#2071): the own sessions on the dev fake server.
// The fake's sessions are its session map (token -> account); a session's id is
// derived from its token, so it is stable and names no token. The calling
// session is first and current; the others follow in the order they were
// opened. A close removes the session from the map, as the fake's logout does,
// so its next request is 401. Every value is invented; no device is noted.
import { createHash } from "node:crypto";

import type { Handlers } from "./server.ts";
import type { State } from "./state.ts";

/** A lowercase UUID of version 8 derived from a session token. */
export function fakeSessionId(token: string): string {
  const bytes = createHash("sha256")
    .update(`ductura-dev-session-id\n${token}`)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The tokens of one account, the fake's session map in its order. */
const tokensOf = (state: State, accountId: string) =>
  [...state.sessions].filter(([, id]) => id === accountId).map(([token]) => token);

export const PROFILE_SESSIONS_HANDLERS: Handlers = {
  "profile.sessions.get": ({ state, account, token, now }) => {
    if (account === null || token === null) return { error: "unauthorized" };
    const at = now.toISOString();
    const others = tokensOf(state, account.id).filter((other) => other !== token);
    return {
      status: 200,
      body: {
        sessions: [token, ...others].map((each) => ({
          sessionId: fakeSessionId(each),
          issuedAt: at,
          lastSeenAt: at,
          browser: "unknown" as const,
          platform: "unknown" as const,
          current: each === token,
        })),
      },
    };
  },
  "profile.session-close.post": ({ state, account, token, params }) => {
    if (account === null || token === null) return { error: "unauthorized" };
    if (params.sessionId === fakeSessionId(token)) return { error: "conflict" };
    const target = tokensOf(state, account.id).find(
      (each) => fakeSessionId(each) === params.sessionId,
    );
    if (target === undefined) return { error: "not_found" };
    state.sessions.delete(target);
    return { status: 204 };
  },
  "profile.sessions-close-others.post": ({ state, account, token }) => {
    if (account === null || token === null) return { error: "unauthorized" };
    const others = tokensOf(state, account.id).filter((each) => each !== token);
    for (const each of others) state.sessions.delete(each);
    return { status: 200, body: { closed: others.length } };
  },
};
