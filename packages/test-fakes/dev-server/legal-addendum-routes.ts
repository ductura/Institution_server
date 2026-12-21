// Legal-addendum routes of the dev fake server (ARH-D3, D-301): the
// institution's administrator reads the addendum and proposes a version; the
// operator reads the open proposals and approves or rejects them. As on the real
// server a language with an open proposal refuses a second one (409), a version
// that is not proposed is 404, whoever proposed a version may not decide it
// (403; the list marks it), and an approved version is in force from the later of
// its effective instant and its decision. All texts are invented.
import { createHash } from "node:crypto";

import type { Operations } from "../../contracts/index.ts";
import type { Handlers } from "./server.ts";
import type { State } from "./state.ts";

type Version = Operations["institution.legal-addendum.get"]["success"]["body"]["versions"][number];
type Current = Operations["institution.legal-addendum.get"]["success"]["body"]["current"];

const FAKE_INSTITUTION = "00000000-0000-4000-8000-5e5500000001";

/** One version of the fake's addendum, with its text and the account key of who proposed it. */
export type FakeAddendumVersion = Version & { content: string; proposedBy: string };

const later = (a: string, b: string) => (a > b ? a : b);

function inForce(state: State, language: "hr" | "en", now: string): Current["hr"] {
  const live = state.legalAddenda
    .filter((v) => v.language === language && v.inForceAt !== null && v.inForceAt <= now)
    .sort((a, b) => b.version - a.version)[0];
  if (live === undefined) return null;
  return {
    version: live.version,
    content: live.content,
    contentSha256: live.contentSha256,
    inForceAt: live.inForceAt!,
  };
}

export const LEGAL_ADDENDUM_HANDLERS: Handlers = {
  "institution.legal-addendum.get": ({ state, account, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const at = now.toISOString();
    return {
      status: 200,
      body: {
        current: { hr: inForce(state, "hr", at), en: inForce(state, "en", at) },
        versions: state.legalAddenda.map(
          ({ content: _content, proposedBy: _by, ...version }) => version,
        ),
      },
    };
  },
  "institution.legal-addendum.post": ({ state, account, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const same = state.legalAddenda.filter((v) => v.language === body.language);
    if (same.some((v) => v.status === "proposed")) return { error: "conflict" };
    const version: FakeAddendumVersion = {
      id: String(state.legalAddenda.length + 1),
      language: body.language,
      version: same.length + 1,
      contentSha256: createHash("sha256").update(body.content, "utf8").digest("hex"),
      effectiveAt: body.effectiveAt,
      proposedAt: now.toISOString(),
      status: "proposed",
      decidedByKind: null,
      decidedAt: null,
      inForceAt: null,
      content: body.content,
      proposedBy: account.key,
    };
    state.legalAddenda.push(version);
    return {
      status: 201,
      body: { id: version.id, version: version.version, contentSha256: version.contentSha256 },
    };
  },
  "institution.legal-addendum-proposals.get": ({ state, account }) => {
    if (account === null) return { error: "unauthorized" };
    if (account.key !== "operater") return { error: "forbidden" };
    return {
      status: 200,
      body: {
        proposals: state.legalAddenda
          .filter((v) => v.status === "proposed")
          .map((v) => ({
            id: v.id,
            institutionId: FAKE_INSTITUTION,
            language: v.language,
            version: v.version,
            content: v.content,
            contentSha256: v.contentSha256,
            proposedAt: v.proposedAt,
            effectiveAt: v.effectiveAt,
            ownProposal: v.proposedBy === account.key,
          })),
      },
    };
  },
  "institution.legal-addendum-decision.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (account.key !== "operater") return { error: "forbidden" };
    const version = state.legalAddenda.find((v) => v.id === params.id);
    if (version === undefined || version.status !== "proposed") return { error: "not_found" };
    if (version.proposedBy === account.key) return { error: "forbidden" };
    const at = now.toISOString();
    version.status = body.approve ? "approved" : "rejected";
    version.decidedByKind = "operator";
    version.decidedAt = at;
    version.inForceAt = body.approve ? later(version.effectiveAt, at) : null;
    return {
      status: 200,
      body: { id: version.id, status: version.status, inForceAt: version.inForceAt },
    };
  },
};
