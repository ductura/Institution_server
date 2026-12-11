// Google Docs on the dev fake server (SRV-GDOCS): the export needs the fake
// Google connection, is the caller's own or their student's work only, and
// names the saved revision. Every value is invented.
import { describe, expect, it } from "vitest";

import { fakeCloudConnect } from "./cloud-import-routes.ts";
import { GDOCS_HANDLERS } from "./gdocs-routes.ts";
import type { State } from "./state.ts";

const STUDENT = { id: "izmisljeni-student-1" };
const OTHER = { id: "izmisljeni-student-2" };
const DOC = "izmisljeni-rad-0001";
const NOW = new Date("2026-11-20T11:00:00.000Z");

function state(): State {
  return {
    assignments: [],
    courses: [],
    mentorships: [],
    revisionRequests: [],
    works: [{ documentId: DOC, studentId: STUDENT.id, assignmentId: "x", revision: 3 }],
  } as unknown as State;
}

type Answer = { status?: number; body?: Record<string, unknown>; error?: string };
const call = (id: keyof typeof GDOCS_HANDLERS, input: Record<string, unknown>) =>
  (GDOCS_HANDLERS[id] as unknown as (input: unknown) => Answer)({
    account: STUDENT,
    query: {},
    params: { documentId: DOC },
    body: {},
    now: NOW,
    ...input,
  });

describe("the fake Google Docs", () => {
  it("is on and connected only after the fake callback", () => {
    const fake = state();
    expect(call("gdocs.status.get", { state: fake }).body).toEqual({
      enabled: true,
      connected: false,
    });
    fakeCloudConnect(fake, "google");
    expect(call("gdocs.status.get", { state: fake }).body).toEqual({
      enabled: true,
      connected: true,
    });
  });

  it("exports the newest revision once connected", () => {
    const fake = state();
    expect(call("work.gdocs-export.post", { state: fake }).error).toBe("cloud_not_connected");
    fakeCloudConnect(fake, "google");
    const answer = call("work.gdocs-export.post", { state: fake });
    expect(answer.status).toBe(200);
    expect(answer.body?.revision).toBe(3);
    expect(String(answer.body?.documentUrl)).toMatch(
      /^https:\/\/docs\.google\.com\/document\/d\/izmisljeni[0-9a-f]{24}\/edit$/u,
    );
  });

  it("another's work and an unknown revision are not found", () => {
    const fake = state();
    fakeCloudConnect(fake, "google");
    expect(call("work.gdocs-export.post", { state: fake, account: OTHER }).error).toBe("not_found");
    expect(call("work.gdocs-export.post", { state: fake, body: { versionId: "2" } }).error).toBe(
      "not_found",
    );
    expect(call("work.gdocs-export.post", { state: fake, account: null }).error).toBe(
      "unauthorized",
    );
  });
});
