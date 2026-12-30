// GET /api/v1/me (contract Ductus#2028 c.6993786629 §3.3): the front of the
// institution reads the signed-in account after the AAI@EduHr login; on 401 it
// sends the browser to /api/v1/auth/login. The account comes from the session
// token inside app.my_account(), never from a parameter. As the interface
// language GET: one well-formed live session cookie, and Sec-Fetch-Site, when
// sent, must be same-origin (the pipeline checks only state-changing methods).
// journalScope is principalScope of the internal ids (SRV-JS, Ductus#2028
// c.7020997158): the ids themselves never leave the server. sessionTag is
// accountSessionTag of the live token (SRV-ST, c.7023897577), sent only after
// the database has confirmed the session. mentorshipEligible (SRV-MENTOR-PRAVO)
// is app.actor_mentorship_eligible() of the same session, read only here, so
// the other routes that read the account for a role pay nothing for it.
// ARH-B1b (owner's decisions O1 and O5): roles may be empty (no default
// student), and operator and appAdmin say whether the account is on the
// operator list (app.operator_session_state() is confirmed or unconfirmed) and
// whether app.my_app_admin() holds for it. Both come from the existing database
// readers of the same session; neither grants anything here, the routes that
// need either still check it themselves.
import { ROUTES } from "../contracts/index.ts";
import {
  createAppAdminReader,
  createMentorshipEligibilityReader,
  createMyAccountReader,
  createJournalKeyReader,
  createOperatorSessionReader,
  type MentorshipEligibilityReader,
  type MyAccountReader,
} from "../database/index.ts";
import { accountSessionTag, liveSessionTokenFromCookie, principalScope } from "../session/index.ts";

import type { Databases } from "./databases.ts";
import { reportServerError } from "./error-catalog.ts";
import { sendProblem } from "./problem.ts";
import { requestIdOf } from "./request-id.ts";
import { type Route, sendJson } from "./router.ts";

const CONTRACT = (() => {
  const found = ROUTES.find((route) => route.id === "profile.me.get");
  if (found === undefined) throw new Error("no contract profile.me.get");
  return found;
})();

/** Whether the session's account is on the operator list and is the application administrator. */
export type MeStanding = { readonly operator: boolean; readonly appAdmin: boolean };
/** Throws an error with code ZD401 when the session has ended, anything else when unavailable. */
export type MeStandingReader = (token: string) => Promise<MeStanding>;

const sessionEnded = () => Object.assign(new Error("session ended"), { code: "ZD401" });

/** The standing from the operator and app-admin readers of the database. */
export function createMeStandingReader(
  readOperator: (token: string) => Promise<string>,
  readAppAdmin: (token: string) => Promise<{ ok: boolean; reason?: string }>,
): MeStandingReader {
  return async (token) => {
    const state = await readOperator(token);
    if (state === "unauthenticated") throw sessionEnded();
    if (state !== "confirmed" && state !== "unconfirmed" && state !== "not_listed") {
      throw new Error(`operator state outside its class: ${state}`);
    }
    const admin = await readAppAdmin(token);
    if (!admin.ok && admin.reason === "unauthenticated") throw sessionEnded();
    return { operator: state !== "not_listed", appAdmin: admin.ok };
  };
}

export function createMeRoute(
  read: MyAccountReader,
  readEligible: MentorshipEligibilityReader,
  readStanding: MeStandingReader,
  readKey: (token: string) => Promise<string>,
): Route {
  return {
    contract: CONTRACT,
    async handle(request, response) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      try {
        const account = await read(token);
        if (!account.ok) return sendProblem(response, 401, "unauthorized");
        const mentorshipEligible = await readEligible(token);
        const { operator, appAdmin } = await readStanding(token);
        if (request.headers["ductus-journal-key"] === "1" && site?.[0] === "same-origin") {
          const key = await readKey(token);
          response.setHeader("Cache-Control", "private, no-store");
          response.setHeader("Ductus-Journal-Key", key);
        }
        sendJson(response, 200, {
          ...account.value,
          journalScope: principalScope(account.userId, account.institutionId),
          sessionTag: accountSessionTag(token),
          mentorshipEligible,
          operator,
          appAdmin,
        });
      } catch (error) {
        // The session can end between the account, eligibility and standing transactions.
        const code = error instanceof Error && "code" in error ? error.code : undefined;
        if (code === "ZD401") return sendProblem(response, 401, "unauthorized");
        reportServerError("route", error, requestIdOf(response), CONTRACT.id);
        sendProblem(response, 503, "unavailable");
      }
    },
  };
}

/** The route over main's application withActor. */
export function createMeRouteFor(main: Pick<Databases["main"], "withActor">): Route {
  return createMeRoute(
    createMyAccountReader(main.withActor),
    createMentorshipEligibilityReader(main.withActor),
    createMeStandingReader(
      createOperatorSessionReader(main.withActor),
      createAppAdminReader(main.withActor),
    ),
    createJournalKeyReader(main.withActor),
  );
}
