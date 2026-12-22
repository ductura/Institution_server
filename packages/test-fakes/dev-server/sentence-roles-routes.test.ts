// RAZ-4-ULOGE-UGOVOR-SRV on the dev fake server: only the teacher of the work
// learns whether it was submitted; the student who owns it, an unknown work
// and a request without a session never do (C-23).
import { expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { send, signIn } from "./testing.ts";

const url = (documentId: string) => `/api/v1/works/${documentId}/sentence-roles`;

it("answers the teacher 409 by the state of the work and everyone else 404 or 401", async () => {
  const state = createState();
  const teacher = await signIn(state, "nastavnik");
  const student = await signIn(state, "student");
  const work = state.works.find((w) => w.documentId === IDS.document)!;

  for (const [submittedAt, code] of [
    [null, "work_not_submitted"],
    ["2026-12-01T10:00:00.000Z", "model_not_released"],
  ] as const) {
    work.submittedAt = submittedAt;
    const own = await send(state, url(IDS.document), { headers: teacher });
    expect(own.status).toBe(409);
    expect(own.json).toMatchObject({ code });

    for (const [headers, documentId] of [
      [student, IDS.document],
      [teacher, "izmisljeni-nepostojeci-rad"],
    ] as const) {
      const refused = await send(state, url(documentId), { headers });
      expect(refused.status).toBe(404);
      expect(refused.json).toMatchObject({ code: "not_found" });
    }
    expect((await send(state, url(IDS.document), {})).status).toBe(401);
  }
});
