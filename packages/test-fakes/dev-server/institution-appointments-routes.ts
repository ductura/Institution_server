import type { Context, Handlers } from "./server.ts";
import type { Account, Role } from "./state.ts";

// ARH-D1: an administrator appoints administrators and network engineers of the own institution
// and revokes network engineers (D-297). The fake has one institution: a person who is no account
// of the fake reads 404, as another institution's person does on the server, and so does the
// administrator themself. A repeat answers false and changes nothing. The list holds the
// administrators and network engineers the fake knows, appointed at one invented time; whom the
// fake cannot vouch for is granted by nobody.
const GRANTED_AT = "2026-09-01T08:00:00.000Z";
const LISTED = [
  ["institution_admin", "admin"],
  ["network_engineer", "network_engineer"],
] as const satisfies readonly (readonly [Role, string])[];

type Change = { readonly role: Role; readonly add: boolean };

const name = (a: Account) => ({ givenName: a.givenName, familyName: a.familyName });

type Target =
  | "institution.admin-appointment.post"
  | "institution.network-engineer-appointment.post"
  | "institution.network-engineer-revocation.post";

function change({ role, add }: Change, { state, account, params }: Context<Target>) {
  if (account === null) return { error: "unauthorized" } as const;
  if (!account.roles.includes("institution_admin")) return { error: "forbidden" } as const;
  const userId = params.userId.toLowerCase();
  const person = state.accounts.find((a) => a.id === userId);
  if (person === undefined || person.id === account.id) return { error: "not_found" } as const;
  const holds = person.roles.includes(role);
  if (add && !holds) person.roles.push(role);
  if (!add && holds) person.roles = person.roles.filter((r) => r !== role);
  return holds !== add;
}

export const INSTITUTION_APPOINTMENT_HANDLERS: Handlers = {
  "institution.appointments.get": ({ state, account }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const entries = LISTED.flatMap(([role, wire]) =>
      state.accounts
        .filter((a) => a.roles.includes(role))
        .sort(
          (a, b) =>
            a.familyName.localeCompare(b.familyName, "hr") ||
            a.givenName.localeCompare(b.givenName, "hr") ||
            a.id.localeCompare(b.id),
        )
        .map((a) => ({
          personId: a.id,
          name: name(a),
          role: wire,
          grantedAt: GRANTED_AT,
          grantedBy: null,
        })),
    );
    return { status: 200, body: { entries } };
  },
  "institution.admin-appointment.post": (request) => {
    const done = change({ role: "institution_admin", add: true }, request);
    return typeof done === "boolean" ? { status: 200, body: { appointed: done } } : done;
  },
  "institution.network-engineer-appointment.post": (request) => {
    const done = change({ role: "network_engineer", add: true }, request);
    return typeof done === "boolean" ? { status: 200, body: { appointed: done } } : done;
  },
  "institution.network-engineer-revocation.post": (request) => {
    const done = change({ role: "network_engineer", add: false }, request);
    return typeof done === "boolean" ? { status: 200, body: { revoked: done } } : done;
  },
};
