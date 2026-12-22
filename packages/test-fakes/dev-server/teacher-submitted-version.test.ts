// PODRIJETLO-404-RAZLIKA-SRV on the dev fake server: a revision that is not the live submission is
// 404 with reason revision_not_submitted for the teacher of the course, and the plain 404 for
// everyone else and for an unknown work (C-23).
import type { TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { expect, it } from "vitest";

import { ROUTES } from "../../../server/contracts/index.ts";
import { createState, IDS } from "./index.ts";
import { send, signIn } from "./testing.ts";

const NOT_FOUND = ROUTES.find(
  (route) => route.id === "teacher.work.submitted-version.get",
)!.errors.find((e) => e.status === 404)!;
const url = (documentId: string, revision: number) =>
  `/api/v1/teacher/works/${documentId}/submitted-versions/${revision}`;

it("tells only the teacher of the course that a revision was not submitted", async () => {
  const state = createState();
  const teacher = await signIn(state, "nastavnik");
  const student = await signIn(state, "student");

  const own = await send(state, url(IDS.document, 1), { headers: teacher });
  expect(own.status).toBe(404);
  expect(own.json).toMatchObject({ error: "not_found", reason: "revision_not_submitted" });
  expect(Value.Check(NOT_FOUND.body as TSchema, own.json)).toBe(true);

  for (const [headers, documentId] of [
    [student, IDS.document],
    [teacher, "izmisljeni-nepostojeci-rad"],
  ] as const) {
    const refused = await send(state, url(documentId, 1), { headers });
    expect(refused.status).toBe(404);
    expect(refused.json).not.toHaveProperty("reason");
  }
});
