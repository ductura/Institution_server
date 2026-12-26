import {
  EXPIRY_ROLES,
  ROLE_ENDS_PAGE,
  ROLE_EXPIRIES_DAYS,
} from "../../../server/contracts/index.ts";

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
const endOf = (state: object, userId: string, role: string) =>
  JSON.parse(EXPIRIES.get(state)?.get(`${userId} ${role}`) ?? "[null,null]") as [
    string | null,
    string | null,
  ];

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
  // NAS-ROK-1-SRV: what the change above set, for one role and for those that end soon.
  "institution.role-expiry.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const role = ROLES[params.role];
    if (role === undefined) return { error: "invalid_input" };
    const person = state.accounts.find((a) => a.id === params.userId.toLowerCase());
    if (person === undefined || !person.roles.includes(role)) return { error: "not_found" };
    const [expiresAt, reason] = endOf(state, person.id, params.role);
    return { status: 200, body: { expiresAt, reason } };
  },
  "institution.role-expiries.get": ({ state, account, query, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const last = now.getTime() + Number(query.days ?? ROLE_EXPIRIES_DAYS) * 86_400_000;
    const roles = state.accounts
      .flatMap((a) =>
        EXPIRY_ROLES.filter((role) => a.roles.includes(ROLES[role]!)).flatMap((role) => {
          const [expiresAt] = endOf(state, a.id, role);
          const at = expiresAt === null ? NaN : Date.parse(expiresAt);
          if (expiresAt === null || !(at > now.getTime() && at <= last)) return [];
          const name = { givenName: a.givenName, familyName: a.familyName };
          return [{ personId: a.id, name, role, expiresAt }];
        }),
      )
      .sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt));
    const page = Number(query.page ?? 1);
    const rows = roles.slice((page - 1) * ROLE_ENDS_PAGE, page * ROLE_ENDS_PAGE);
    return { status: 200, body: { roles: rows, page, total: roles.length } };
  },
  // The fake ends no role, so nobody is left with work and without one.
  "institution.work-without-role.get": ({ account, query }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    return { status: 200, body: { people: [], page: Number(query.page ?? 1), total: 0 } };
  },
};
