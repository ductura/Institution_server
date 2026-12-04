// SRV-OBAV-ARHIVA-MENTOR on the dev fake server: the notice of an opened mentorship is archived,
// snoozed and restored by its student, the mentorship list gives the state, and the teacher gets
// 404 as the real server answers. Invented texts only.
import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const LIST = "/api/v1/notifications/mentorship-opened";

describe("the notice of an opened mentorship", () => {
  it("keeps its archive and snooze for the student only", async () => {
    const state = createState();
    const student = { ...(await signIn(state, "student")), ...ORIGIN };
    const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
    const opened = await send(state, "/api/v1/mentorships", {
      method: "POST",
      headers: teacher,
      body: { studentId: IDS.student, workType: "master_thesis", topic: "Izmišljena tema rada" },
    });
    expect(opened.status).toBe(201);
    const fresh = await send(state, LIST, { headers: student });
    expect(contractProblems("notifications.mentorship-opened.list.get", fresh)).toEqual([]);
    const notice = (fresh.json as { notifications: { id: string }[] }).notifications[0]!;
    expect(notice).toMatchObject({ archivedAt: null, snoozedUntil: null });
    const path = (action: string) => `/api/v1/notifications/${notice.id}/${action}`;

    for (const action of ["archive", "restore"]) {
      expect((await send(state, path(action), { method: "POST", headers: teacher })).status).toBe(
        404,
      );
    }
    expect((await send(state, path("archive"), { method: "POST", headers: student })).status).toBe(
      204,
    );
    const until = new Date(Date.now() + 3_600_000).toISOString();
    expect(
      (await send(state, path("snooze"), { method: "POST", headers: student, body: { until } }))
        .status,
    ).toBe(204);
    const kept = await send(state, LIST, { headers: student });
    expect(contractProblems("notifications.mentorship-opened.list.get", kept)).toEqual([]);
    expect((kept.json as { notifications: unknown[] }).notifications[0]).toMatchObject({
      id: notice.id,
      archivedAt: expect.stringMatching(/Z$/u),
      snoozedUntil: until,
    });
    expect((await send(state, path("restore"), { method: "POST", headers: student })).status).toBe(
      204,
    );
    expect(
      ((await send(state, LIST, { headers: student })).json as { notifications: unknown[] })
        .notifications[0],
    ).toMatchObject({ archivedAt: null, snoozedUntil: null });
  });
});
