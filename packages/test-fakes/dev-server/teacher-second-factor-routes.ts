// IDE-2FA-SRV-NASTAVNIK: the institution setting "teachers must use two-step
// sign-in" on the dev fake server (institution.teacher-second-factor.get and
// .put). Off by default; only an administrator reads and changes it. The fake
// keeps the value per state and does not gate the teachers' routes: the gate
// is the real server's (server/http/second-factor-gate.ts).
import type { Handlers } from "./server.ts";
import type { State } from "./state.ts";

const REQUIRED = new WeakMap<State, boolean>();

export const TEACHER_SECOND_FACTOR_HANDLERS: Handlers = {
  "institution.teacher-second-factor.get": ({ state, account, header, query }) => {
    const site = header("sec-fetch-site");
    if (site !== undefined && site !== "same-origin") return { error: "forbidden" };
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    if (Object.keys(query).length > 0) return { error: "invalid_input" };
    return { status: 200, body: { required: REQUIRED.get(state) ?? false } };
  },
  "institution.teacher-second-factor.put": ({ state, account, body }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const changed = (REQUIRED.get(state) ?? false) !== body.required;
    REQUIRED.set(state, body.required);
    return { status: 200, body: { changed } };
  },
};
