import type { Handlers } from "./server.ts";
import type { Account, Role } from "./state.ts";

// ADM-KOR-1-SRV: the list of the users of the institution, for its administrator. The fake reads
// the roles of its invented accounts: a person with a role is active, one with none is pending (no
// left state is reachable here: offboarding keeps the account). lastSignInAt is always null
// (DAN-581: no login time is shown), as in every vector of the route.
const PAGE = 100;
const ORDER = [
  ["institution_admin", "admin"],
  ["network_engineer", "network_engineer"],
  ["teacher", "teacher"],
  ["student", "student"],
] as const satisfies readonly (readonly [Role, string])[];

const rolesOf = (account: Account) =>
  ORDER.filter(([role]) => account.roles.includes(role)).map(([, wire]) => wire);

/** Case and diacritics aside, as institution.folded_name. */
const folded = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[đð]/giu, "d")
    .replace(/ł/giu, "l")
    .replace(/ø/giu, "o")
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .trim();

type Found = { name: { givenName: string; familyName: string } };
const byName = (a: Found & { personId: string }, b: Found & { personId: string }) =>
  a.name.familyName.localeCompare(b.name.familyName, "hr") ||
  a.name.givenName.localeCompare(b.name.givenName, "hr") ||
  a.personId.localeCompare(b.personId);

export const INSTITUTION_USERS_HANDLERS: Handlers = {
  "institution.users.get": ({ state, account, query }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const users = state.accounts
      .map((a) => ({
        personId: a.id,
        name: { givenName: a.givenName, familyName: a.familyName },
        roles: rolesOf(a),
        state: a.roles.length > 0 ? ("active" as const) : ("pending" as const),
        lastSignInAt: null,
      }))
      .filter((u) => query.role === undefined || u.roles.some((role) => role === query.role))
      .filter((u) => query.state === undefined || u.state === query.state)
      .sort(byName);
    const page = query.page === undefined ? 1 : Number(query.page);
    return {
      status: 200,
      body: { users: users.slice((page - 1) * PAGE, page * PAGE), page, total: users.length },
    };
  },
  // D1: the same people by a part of their name. appointable leaves out the caller; nobody has left here.
  "institution.users-search.get": ({ state, account, query }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const asked = String(query.name);
    if (/\p{Cc}/u.test(asked) || [...folded(asked).replace(/ /gu, "")].length < 2)
      return { error: "invalid_input" };
    const words = folded(asked).split(" ");
    const found = state.accounts
      .map((a) => ({
        personId: a.id,
        name: { givenName: a.givenName, familyName: a.familyName },
        roles: rolesOf(a),
        state: a.roles.length > 0 ? ("active" as const) : ("pending" as const),
        full: `${folded(a.givenName)} ${folded(a.familyName)}`,
      }))
      .filter((u) => words.every((word) => u.full.includes(word)))
      .filter((u) => query.role === undefined || u.roles.some((role) => role === query.role))
      .filter((u) => query.state === undefined || u.state === query.state)
      .filter((u) => query.appointable === undefined || u.personId !== account.id)
      .sort(byName);
    const users = found.slice(0, PAGE).map(({ full, ...user }) => {
      const same = found.filter((u) => u.personId !== user.personId && u.full === full);
      return {
        ...user,
        sameName: same.length > 0,
        sameNameAndRoles: same.some((u) => u.roles.join() === user.roles.join()),
      };
    });
    return { status: 200, body: { users, more: found.length > PAGE } };
  },
};
