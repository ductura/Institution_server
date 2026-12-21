// ARH-D3 on the dev fake server: the operator lists the open proposals of a legal
// addendum and decides them, except their own (D-301). Every text is invented.
import { describe, expect, it } from "vitest";

import { createState } from "./index.ts";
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
        { id: "1", ownProposal: true },
        { id: "2", ownProposal: false },
      ],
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
});
