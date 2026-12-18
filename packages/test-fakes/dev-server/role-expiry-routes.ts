import type { Handlers } from "./server.ts";
import type { Role } from "./state.ts";

// PRISTUP-ROK-SRV: an administrator gives a teacher or administrator role of another person an end
// date, or takes it away. Only an administrator, never for their own role; a person who is no
// account of the fake, or does not hold the role, reads 404, as the server does. The fake keeps
// the end dates in memory only, so a repeated change answers changed false; it does not end a
// role at its date and does not guard the last administrator.
const ROLES: Readonly<Record<string, Role | undefined>> = {
  teacher: "teacher",
  admin: "institution_admin",
};
const EXPIRIES = new WeakMap<object, Map<string, string>>();

export const ROLE_EXPIRY_HANDLERS: Handlers = {
  "institution.role-expiry.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const role = ROLES[params.role];
    if (role === undefined) return { error: "invalid_input" };
    const userId = params.userId.toLowerCase();
    if (userId === account.id) return { error: "forbidden" };
    const person = state.accounts.find((a) => a.id === userId);
    if (person === undefined || !person.roles.includes(role)) return { error: "not_found" };
    const { expiresAt, reason } = body;
    if (expiresAt !== null && Date.parse(expiresAt) <= now.getTime())
      return { error: "invalid_input" };
    const kept = EXPIRIES.get(state) ?? new Map<string, string>();
    EXPIRIES.set(state, kept);
    const key = `${userId} ${params.role}`;
    const next = JSON.stringify([expiresAt, reason]);
    const changed = (kept.get(key) ?? JSON.stringify([null, null])) !== next;
    kept.set(key, next);
    return { status: 200, body: { changed } };
  },
};
