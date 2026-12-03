// The fake name of a saved point (SRV-ED-VERZIJA-TOCKA) answers as
// app.record_revision_point does: the revision the work is at, one name per
// revision (the first stays), nothing before the first save, 404 for anyone
// but the owner; the versions list shows the name. Every value is invented.
import { describe, expect, it } from "vitest";

import type { State } from "./state.ts";
import { VERSIONS_HANDLERS } from "./versions-routes.ts";

const STUDENT = { id: "izmisljeni-student-1" };
const OTHER = { id: "izmisljeni-student-2" };
const DOCUMENT = "izmisljeni-rad-0001";

function stateAt(revision: number): State {
  return {
    assignments: [],
    courses: [],
    mentorships: [],
    revisionRequests: [],
    works: [
      {
        documentId: DOCUMENT,
        assignmentId: "izmisljeni-zadatak-1",
        studentId: STUDENT.id,
        revision,
        lastChangeAt: "2026-12-03T10:15:42.000Z",
        submittedAt: null,
        versionSnapshots: new Map<number, string>(),
      },
    ],
  } as unknown as State;
}

const save = (state: State, name: string, account: object | null = STUDENT) =>
  (VERSIONS_HANDLERS["work.checkpoints.post"] as (input: unknown) => unknown)({
    state,
    account,
    params: { documentId: DOCUMENT },
    body: { name },
    query: {},
  });
const list = (state: State) =>
  (VERSIONS_HANDLERS["work.versions.get"] as (input: unknown) => unknown)({
    state,
    account: STUDENT,
    params: { documentId: DOCUMENT },
    query: {},
  });

describe("the fake name of a saved point", () => {
  it("names the revision the work is at, and the list shows it", () => {
    const state = stateAt(4);
    expect(save(state, "Prije preslagivanja Analize")).toEqual({
      status: 200,
      body: { outcome: "saved", revision: 4 },
    });
    expect(list(state)).toMatchObject({
      status: 200,
      body: {
        versions: [{ kind: "checkpoint", revision: 4, name: "Prije preslagivanja Analize" }],
      },
    });
  });

  it("keeps the first name of a revision", () => {
    const state = stateAt(2);
    save(state, "Prva");
    expect(save(state, "Druga")).toEqual({
      status: 200,
      body: { outcome: "already_saved", revision: 2 },
    });
    expect(list(state)).toMatchObject({ body: { versions: [{ name: "Prva" }] } });
  });

  it("keeps nothing before the first save", () => {
    expect(save(stateAt(0), "Prva")).toEqual({
      status: 200,
      body: { outcome: "no_saved_revision" },
    });
  });

  it("is 404 for another student and 401 without a session", () => {
    const state = stateAt(3);
    expect(save(state, "Tuđa", OTHER)).toEqual({ error: "not_found" });
    expect(save(state, "Bez sesije", null)).toEqual({ error: "unauthorized" });
    expect(list(state)).toMatchObject({ body: { versions: [{ revision: 3 }] } });
    expect(JSON.stringify(list(state))).not.toContain("Tuđa");
  });
});
