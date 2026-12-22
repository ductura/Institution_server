import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { InstitutionSlug } from "./institution-onboarding.ts";
import { MUTATION_GUARD } from "./shared.ts";

// ARH-D3 (D-301): the HTTP layer over the institution's legal addendum in the
// legal database (legal.propose_institution_addendum,
// legal.decide_institution_addendum, legal.current_institution_addendum,
// legal.institution_addendum_versions; migration 20261118170000). The
// institution's administrator reads and proposes for the caller's own
// institution only, which comes from the session; the platform's lawyer, an
// application administrator or a confirmed operator, reads the open proposals
// of every institution (legal.open_institution_addendum_proposals; migration
// 20261118180000) and approves or rejects them, except the caller's own
// (403 forbidden; migration 20261118190000; `ownProposal` in the list says
// which). The decision is final, so the list names each institution, from the
// main database (app.addendum_institution_labels; migration 20261226530000).
// The text of a version is stored whole, with its SHA-256.

/** The most open proposals one answer carries, those that cannot be shown among them. */
export const LEGAL_ADDENDUM_PROPOSALS_PAGE = 100;

/** A version's id in the legal database: a positive bigint, as decimal digits. */
const VersionId = Type.String({ pattern: "^[1-9][0-9]{0,18}$" });
/** Date.toISOString of a finite instant. */
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
const Sha256 = Type.String({ pattern: "^[0-9a-f]{64}$" });
const Language = Type.Union([Type.Literal("hr"), Type.Literal("en")]);
const Status = Type.Union([
  Type.Literal("proposed"),
  Type.Literal("approved"),
  Type.Literal("rejected"),
]);
/** institution_addendum.content: 1 to 100000 characters, not only whitespace. */
const Content = Type.String({ minLength: 1, maxLength: 100000, pattern: "\\S" });
const InstitutionId = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
/** At most 200 code points, so at most 400 UTF-16 units. */
const InstitutionName = Type.Union([Type.String({ minLength: 1, maxLength: 400 }), Type.Null()]);
const VersionNumber = Type.Integer({ minimum: 1 });

const InForce = Type.Union([
  closed({ version: VersionNumber, content: Content, contentSha256: Sha256, inForceAt: Instant }),
  Type.Null(),
]);

const Version = closed({
  id: VersionId,
  language: Language,
  version: VersionNumber,
  contentSha256: Sha256,
  effectiveAt: Instant,
  proposedAt: Instant,
  status: Status,
  /** Null while the version is proposed. */
  decidedByKind: Type.Union([Type.Literal("app_admin"), Type.Literal("operator"), Type.Null()]),
  decidedAt: Type.Union([Instant, Type.Null()]),
  /** Set only for an approved version. */
  inForceAt: Type.Union([Instant, Type.Null()]),
});

export const institutionLegalAddendumGet = defineRoute({
  id: "institution.legal-addendum.get",
  method: "GET",
  path: "/api/v1/institution/legal-addendum",
  inventory: "app/api/institution/legal-addendum/route.ts",
  access: "institution_admin",
  summary:
    "The legal addendum of the caller's institution for a confirmed administrator: the text in force in each language, or null, and every version without its text. A caller who is not an administrator is 403.",
  request: {},
  responses: [
    {
      status: 200,
      description: "the addendum in force and the versions, possibly none",
      body: closed({
        current: closed({ hr: InForce, en: InForce }),
        versions: Type.Array(Version),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(403, "forbidden"), error(503, "unavailable")],
});

export const institutionLegalAddendumPost = defineRoute({
  id: "institution.legal-addendum.post",
  method: "POST",
  path: "/api/v1/institution/legal-addendum",
  inventory: "app/api/institution/legal-addendum/route.ts",
  access: "institution_admin",
  summary:
    "An administrator proposes a new version of the institution's legal addendum in one language: exactly {language, content, effectiveAt}, at most 400 KiB, sent as application/json. It is in force only once the platform's lawyer approves it. A caller who is not an administrator is 403; an open proposal in that language is 409; an invalid text or instant is 422.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 409600,
    body: closed({ language: Language, content: Content, effectiveAt: Instant }),
  },
  responses: [
    {
      status: 201,
      description: "the version is proposed",
      body: closed({ id: VersionId, version: VersionNumber, contentSha256: Sha256 }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(403, "forbidden"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const institutionLegalAddendumProposalsGet = defineRoute({
  id: "institution.legal-addendum-proposals.get",
  method: "GET",
  path: "/api/v1/institution/legal-addendum/proposals",
  inventory: "app/api/institution/legal-addendum/proposals/route.ts",
  access: "signed_in",
  summary:
    "The open proposals of a legal addendum in every institution, with their text and the institution's slug and name (null while it has no settings), the earliest proposal first, at most 100 (truncated says there are more), for the platform's lawyer: an application administrator or an operator confirmed with a security key. The id is the one the decision takes; ownProposal marks the caller's own proposal, which the caller may not decide. An open proposal whose stored data cannot be shown is in unreadable instead, with its id, so it can still be rejected, and with what is known of its institution and author. Any other account, an institution's administrator too, is 403.",
  request: {},
  responses: [
    {
      status: 200,
      description:
        "the open proposals, possibly none, those that cannot be shown, and whether there are more",
      body: closed({
        proposals: Type.Array(
          closed({
            id: VersionId,
            institutionId: InstitutionId,
            institutionSlug: InstitutionSlug,
            institutionName: InstitutionName,
            language: Language,
            version: VersionNumber,
            content: Content,
            contentSha256: Sha256,
            proposedAt: Instant,
            effectiveAt: Instant,
            /** The caller proposed it, so another person must decide it. */
            ownProposal: Type.Boolean(),
          }),
          { maxItems: LEGAL_ADDENDUM_PROPOSALS_PAGE },
        ),
        /** Outside the shape above, or of an institution without a name here; null is unknown. */
        unreadable: Type.Array(
          closed({
            id: VersionId,
            institutionId: Type.Union([InstitutionId, Type.Null()]),
            institutionSlug: Type.Union([InstitutionSlug, Type.Null()]),
            institutionName: InstitutionName,
            ownProposal: Type.Union([Type.Boolean(), Type.Null()]),
          }),
          { maxItems: LEGAL_ADDENDUM_PROPOSALS_PAGE },
        ),
        truncated: Type.Boolean(),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(403, "forbidden"), error(503, "unavailable")],
});

export const institutionLegalAddendumDecisionPost = defineRoute({
  id: "institution.legal-addendum-decision.post",
  method: "POST",
  path: "/api/v1/institution/legal-addendum/{id}/decision",
  inventory: "app/api/institution/legal-addendum/[id]/decision/route.ts",
  access: "signed_in",
  summary:
    "The platform's lawyer, an application administrator or an operator confirmed with a security key, approves or rejects a proposed version of an institution's legal addendum: exactly {approve}, at most 1 KiB, sent as application/json. An approved version is in force from its effective instant, or from now if that has passed. Any other account, an institution's administrator too, is 403; an id that is not a proposed version is 404.",
  request: {
    params: closed({ id: Type.String({ minLength: 1, maxLength: 32 }) }),
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({ approve: Type.Boolean() }),
  },
  responses: [
    {
      status: 200,
      description: "the version is decided",
      body: closed({
        id: VersionId,
        status: Type.Union([Type.Literal("approved"), Type.Literal("rejected")]),
        inForceAt: Type.Union([Instant, Type.Null()]),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const institutionLegalAddendumRoutes = [
  institutionLegalAddendumGet,
  institutionLegalAddendumPost,
  institutionLegalAddendumProposalsGet,
  institutionLegalAddendumDecisionPost,
] as const;
