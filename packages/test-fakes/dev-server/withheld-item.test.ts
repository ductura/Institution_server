// R-152 on the dev fake server: the withheld items of a legal hold. All values are invented.
import { randomUUID } from "node:crypto";

import { expect, it } from "vitest";

import { createState } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const HOLD = "00000000-0000-4000-8000-0000000000b1";
const PATH = `/api/v1/institution/legal-holds/${HOLD}/withheld-items`;
const NOTE = { itemType: "private_note", basis: "student_privacy", itemDate: "2026-11-20" };

const setup = async (as: "nastavnik" | "administrator") => {
  const state = createState();
  state.legalHolds.push({
    holdId: HOLD,
    subjectType: "student",
    subjectId: "00000000-0000-4000-8000-0000000000c1",
    caseReference: "IZMISLJENI-SLUCAJ-2026-01",
    placedBy: "00000000-0000-4000-8000-0000000000a2",
    placedAt: "2026-11-20T08:00:00.000Z",
    releasedBy: null,
    releasedAt: null,
  });
  const headers = {
    ...(await signIn(state, as)),
    origin: "http://127.0.0.1:4010",
    "sec-fetch-site": "same-origin",
  };
  return {
    state,
    list: (path = PATH) => send(state, path, { headers }),
    record: (body: object, path = PATH) => send(state, path, { method: "POST", headers, body }),
  };
};

it("records an item once per key, refuses other content and keeps the list after release", async () => {
  const { state, list, record } = await setup("administrator");
  const requestKey = randomUUID();
  const first = await record({ ...NOTE, requestKey });
  expect(contractProblems("institution.withheld-items.post", first)).toEqual([]);
  expect(first.status).toBe(201);
  expect((await record({ ...NOTE, requestKey })).json).toEqual(first.json);
  expect((await record({ ...NOTE, basis: "legal_provision", requestKey })).status).toBe(409);
  expect((await record({ ...NOTE, note: "Izmišljeni tekst." })).status).toBe(422);
  expect((await record({ ...NOTE, itemDate: "2026-02-30" })).status).toBe(422);
  expect((await record({ ...NOTE, itemDate: "2099-01-01" })).status).toBe(422);

  state.legalHolds[0]!.releasedAt = "2026-11-22T08:00:00.000Z";
  expect((await record(NOTE)).status).toBe(409);
  const listed = await list();
  expect(contractProblems("institution.withheld-items.get", listed)).toEqual([]);
  expect(listed.json).toEqual({ items: [expect.objectContaining(NOTE)] });
});

it("is closed to a teacher and unknown for another hold", async () => {
  const teacher = await setup("nastavnik");
  expect((await teacher.list()).status).toBe(403);
  expect((await teacher.record(NOTE)).status).toBe(403);
  const admin = await setup("administrator");
  const unknown = PATH.replace(HOLD, randomUUID());
  expect((await admin.list(unknown)).status).toBe(404);
  expect((await admin.record(NOTE, unknown)).status).toBe(404);
});
