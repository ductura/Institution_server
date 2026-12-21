// ARH-D3 on the dev fake server: the operator lists the open proposals of a legal
// addendum and decides them, except their own (D-301). Every text is invented.
import { describe, expect, it } from "vitest";

import { createState } from "./index.ts";
import { INSTITUTION } from "./state.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const LIST = "/api/v1/institution/legal-addendum/proposals";

function proposal(id: string, version: number, proposedBy: string) {
  return {
    id,
    language: "en" as const,
    version,
    contentSha256: "0".repeat(64),
    effectiveAt: "2027-01-01T00:00:00.000Z",
    proposedAt: `2026-12-20T08:00:0${id}.000Z`,
    status: "proposed" as const,
    decidedByKind: null,
    decidedAt: null,
    inForceAt: null,
    content: "An invented addendum to the terms.",
    proposedBy,
  };
}

describe("legal addendum proposals", () => {
  it("marks the caller's own proposal, refuses to decide it and leaves it open", async () => {
    const state = createState();
    state.legalAddenda.push(proposal("1", 1, "operater"), proposal("2", 2, "administrator"));
    const operator = { ...(await signIn(state, "operater")), ...ORIGIN };
    const decide = (id: string, approve: boolean) =>
      send(state, `/api/v1/institution/legal-addendum/${id}/decision`, {
        method: "POST",
        headers: operator,
        body: { approve },
      });

    const listed = await send(state, LIST, { headers: operator });
    expect(contractProblems("institution.legal-addendum-proposals.get", listed)).toEqual([]);
    expect(listed.json).toMatchObject({
      proposals: [
        { id: "1", ownProposal: true, institutionSlug: INSTITUTION.slug },
        { id: "2", ownProposal: false, institutionName: INSTITUTION.displayName },
      ],
      unreadable: [],
      truncated: false,
    });
    expect(JSON.stringify(listed.json)).not.toContain("proposedBy");

    for (const approve of [true, false]) {
      const refused = await decide("1", approve);
      expect(refused.status).toBe(403);
      expect(refused.json).toMatchObject({ code: "forbidden" });
    }
    expect((await decide("2", true)).status).toBe(200);
    expect(state.legalAddenda.map((v) => v.status)).toEqual(["proposed", "approved"]);
  });
  it("stops the list at the limit and says there are more", async () => {
    const state = createState();
    for (let i = 0; i < 101; i += 1) {
      state.legalAddenda.push({
        ...proposal(String(i + 1), i + 1, "administrator"),
        proposedAt: "2026-12-20T08:00:00.000Z",
      });
    }
    const headers = { ...(await signIn(state, "operater")), ...ORIGIN };
    const listed = await send(state, LIST, { headers });
    expect(contractProblems("institution.legal-addendum-proposals.get", listed)).toEqual([]);
    const body = listed.json as { proposals: unknown[]; truncated: boolean };
    expect([body.proposals.length, body.truncated]).toEqual([100, true]);
  });

  it.each(["9999-12-31T24:00:00.000Z", "2027-01-01T00:00:60.000Z", "2100-01-01T00:00:00.000Z"])(
    "refuses the effective instant %s and stores nothing",
    async (effectiveAt) => {
      const state = createState();
      const headers = { ...(await signIn(state, "administrator")), ...ORIGIN };
      const refused = await send(state, "/api/v1/institution/legal-addendum", {
        method: "POST",
        headers,
        body: { language: "hr", content: "Dodatak za probu.", effectiveAt },
      });
      expect(refused.status).toBe(422);
      expect(refused.json).toMatchObject({ code: "invalid_input" });
      expect(state.legalAddenda).toEqual([]);
    },
  );
});
