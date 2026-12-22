// NF-A-OBAVIJEST-SRV (Ductus#2071): the HTTP edge of an administrator's announcement to the
// institution (notifications.institution-announcements.post), exactly as its contract stands. The
// caller and the institution come only from the session; who may, the audience (from membership),
// the bound of 5 a day and the log line are the SECURITY DEFINER RPC's (migration 20261223760000).
// Order: the session cookie (401), the media type (415), the bounded body (413, 408, 400), strict
// JSON (400), the body's shape (422); origin is pipeline step 7. A caller who is not an
// administrator is 403; a course of another institution reads 404, as a missing one.
//
// After the commit, the announcement goes by e-mail to every address the address book has for the
// accounts told. server/server.ts gives no address book (no address is stored, D-73), so nothing is
// sent there; a failure of the e-mail never changes the answer, the announcement already stands.
// With a request key the number sent is recorded, so a repeat sends nothing and answers the number of
// the first call; while that number is not known, the answer says so (emailCountUnknown).
// A log line carries the route and the error, never an id, an address or a text.
import { Value } from "@sinclair/typebox/value";

import {
  institutionAnnouncementPost,
  InstitutionAnnouncementInput,
} from "../../contracts/index.ts";
import {
  createNotifications,
  type InstitutionAnnouncementDraft,
  type InstitutionAnnouncementPosted,
  type WithActor,
} from "../../database/index.ts";
import {
  type AddressBook,
  createEmailServiceFromEnv,
  type EmailService,
  sendAnnouncementEmail,
} from "../../external/email/index.ts";
import { recordActivity } from "../../session/index.ts";
import {
  INSTITUTION_BODY_TIMEOUT_MS,
  readInstitutionJson,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
} from "../index.ts";

const ANSWER = institutionAnnouncementPost.responses[0].body;
const REFUSALS = new Map<string, readonly [number, string]>([
  ["unauthorized", [401, "unauthorized"]],
  ["forbidden", [403, "forbidden"]],
  ["not_found", [404, "not_found"]],
  ["invalid_input", [422, "invalid_input"]],
]);

type Input = { requestKey?: string } & (
  | { audience: "teachers" | "students"; title: string; body: string }
  | { audience: "study_year"; studyYear: number; title: string; body: string }
  | { audience: "course"; courseId: string; title: string; body: string }
);

/** The draft, built from named fields of a body the contract accepted. */
function draftOf(input: Input): InstitutionAnnouncementDraft {
  const text = {
    title: input.title,
    body: input.body,
    ...(input.requestKey === undefined ? {} : { requestKey: input.requestKey.toLowerCase() }),
  };
  switch (input.audience) {
    case "study_year":
      return { audience: "study_year", studyYear: input.studyYear, ...text };
    case "course":
      return { audience: "course", courseId: input.courseId.toLowerCase(), ...text };
    default:
      return { audience: input.audience, ...text };
  }
}

export type InstitutionAnnouncementRouteOptions = {
  readonly post: (
    token: string,
    draft: InstitutionAnnouncementDraft,
  ) => Promise<InstitutionAnnouncementPosted>;
  /** Records the e-mails sent for an announcement with a request key, for a repeat's answer. */
  readonly recordEmails: (token: string, requestKey: string, sent: number) => Promise<void>;
  readonly email: EmailService;
  /** Null: no address is known, so nothing is sent by e-mail. */
  readonly addressBook: AddressBook | null;
  /** Session activity for an accepted announcement (session/recordActivity). */
  readonly recordActivity: (token: string) => Promise<unknown>;
  /** For tests: a shorter body deadline. */
  readonly timeoutMs?: number;
};

export function createInstitutionAnnouncementRoutes(
  options: InstitutionAnnouncementRouteOptions,
): Route[] {
  const timeoutMs = options.timeoutMs ?? INSTITUTION_BODY_TIMEOUT_MS;
  const id = institutionAnnouncementPost.id;

  async function emailed(
    recipientIds: readonly string[],
    draft: InstitutionAnnouncementDraft,
    requestId: string,
  ) {
    if (options.addressBook === null) return 0;
    try {
      const addresses = await options.addressBook(recipientIds);
      return await sendAnnouncementEmail(options.email, addresses, {
        subject: draft.title,
        text: draft.body,
      });
    } catch (error) {
      reportServerError("route", error, requestId, id);
      return 0;
    }
  }

  /** What the answer says of the e-mail: sent and recorded now, or for a repeat as recorded then. */
  async function emailAnswer(
    token: string,
    posted: Extract<InstitutionAnnouncementPosted, { status: "sent" }>,
    draft: InstitutionAnnouncementDraft,
    requestId: string,
  ) {
    if (posted.repeated !== undefined) {
      const known = posted.repeated.emailSentCount;
      return known === null
        ? { emailSentCount: 0, emailCountUnknown: true as const }
        : { emailSentCount: known };
    }
    const emailSentCount = await emailed(posted.recipientIds, draft, requestId);
    if (draft.requestKey !== undefined)
      try {
        await options.recordEmails(token, draft.requestKey, emailSentCount);
      } catch (error) {
        // The e-mail is out and this answer is right; only a repeat will not know the number.
        reportServerError("route", error, requestId, id);
      }
    return { emailSentCount };
  }

  return [
    {
      contract: institutionAnnouncementPost,
      async handle(request, response) {
        const input = await readInstitutionJson(
          request,
          response,
          [],
          institutionAnnouncementPost.request.maxBodyBytes ?? 32_768,
          timeoutMs,
        );
        if (input === null) return;
        if (!Value.Check(InstitutionAnnouncementInput, input.value))
          return sendProblem(response, 422, "invalid_input");
        const draft = draftOf(input.value as Input);
        let posted: InstitutionAnnouncementPosted;
        try {
          posted = await options.post(input.token, draft);
        } catch (error) {
          reportServerError("route", error, requestIdOf(response), id);
          return sendProblem(response, 503, "unavailable");
        }
        if (posted.status !== "sent") {
          const [status, code] = REFUSALS.get(posted.status) ?? [503, "unavailable"];
          return sendProblem(response, status, code);
        }
        const body = {
          announcementId: posted.announcementId,
          recipientCount: posted.recipientCount,
          ...(await emailAnswer(input.token, posted, draft, requestIdOf(response))),
          createdAt: posted.createdAt,
        };
        if (!Value.Check(ANSWER, body)) {
          reportServerError(
            "route",
            new Error("answer outside the contract"),
            requestIdOf(response),
            id,
          );
          return sendProblem(response, 503, "unavailable");
        }
        sendJson(response, 200, body);
        // Only an accepted answer counts, once written; a failure costs only the touch.
        void options.recordActivity(input.token).catch(() => undefined);
      },
    },
  ];
}

/**
 * The route over the main database; server/server.ts mounts it. E-mail is on only with
 * EMAIL_API_KEY and a provider (createEmailServiceFromEnv), and even then nothing is sent without an
 * address book, which no store gives yet.
 */
export function createInstitutionAnnouncementRoutesFor(
  main: { readonly withActor: WithActor },
  env: Readonly<Record<string, string | undefined>> = {},
): Route[] {
  const notifications = createNotifications(main.withActor);
  return createInstitutionAnnouncementRoutes({
    post: (token, draft) => notifications.postInstitutionAnnouncement(token, draft),
    recordEmails: (token, requestKey, sent) =>
      notifications.recordInstitutionAnnouncementEmails(token, requestKey, sent),
    email: createEmailServiceFromEnv(env),
    addressBook: null,
    recordActivity: (token) => recordActivity(token, main.withActor),
  });
}
