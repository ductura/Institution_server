import type { Handlers } from "./server.ts";

// PRISTUP-ODLAZAK-SRV: a person leaves the institution. Only an administrator offboards, never
// themself; a person who is no account of the fake reads 404, as the server does. The fake drops
// the person's teacher, administrator and network engineer roles and ends every session of theirs;
// the student role and the mentorships stay. Nothing to end answers offboardingId null.
const ENDED = new Set(["teacher", "institution_admin", "network_engineer"]);

export const PERSON_OFFBOARDING_HANDLERS: Handlers = {
  "institution.person-offboarding.post": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const userId = params.userId.toLowerCase();
    if (userId === account.id) return { error: "forbidden" };
    const person = state.accounts.find((a) => a.id === userId);
    if (person === undefined) return { error: "not_found" };
    const kept = person.roles.filter((role) => !ENDED.has(role));
    const revokedRoles = person.roles.length - kept.length;
    let closedSessions = 0;
    for (const [token, id] of state.sessions) {
      if (id !== userId) continue;
      state.sessions.delete(token);
      closedSessions += 1;
    }
    person.roles = kept;
    const offboardingId = revokedRoles + closedSessions > 0 ? crypto.randomUUID() : null;
    return { status: 200, body: { offboardingId, revokedRoles, closedSessions } };
  },
};
