// The fake editing place (ED-POB-10) answers as collaboration.get_editing_place
// and set_editing_place do: only the owner, and the last write stays. Every
// value is invented.
import { expect, it } from "vitest";

import type { State } from "./state.ts";
import { VERSIONS_HANDLERS } from "./versions-routes.ts";

const STUDENT = { id: "izmisljeni-student-1" };
const documentId = "izmisljeni-rad-0001";
const state = { works: [{ documentId, studentId: STUDENT.id }] } as unknown as State;
const call = (route: string, input: object) =>
  (VERSIONS_HANDLERS as Record<string, (input: unknown) => unknown>)[route]!({
    state,
    account: STUDENT,
    params: { documentId },
    ...input,
  });
const get = (input: object = {}) => call("work.editing-place.get", input);
const put = (place: object | null, input: object = {}) =>
  call("work.editing-place.put", { body: { place }, ...input });
const NOTHING = { status: 200, body: { place: null, savedAt: null } };

it("keeps, moves and forgets the owner's place", () => {
  expect(get()).toEqual(NOTHING);
  put({ block: "odlomak-1", offset: 2 });
  const kept = put({ block: "odlomak-2", offset: 5 });
  expect(kept).toMatchObject({ status: 200, body: { place: { block: "odlomak-2", offset: 5 } } });
  expect(get()).toEqual(kept);

  const other = { account: { id: "izmisljeni-nastavnik-1" } };
  for (const answer of [get(other), put(null, other), get({ params: { documentId: "x" } })]) {
    expect(answer).toEqual({ error: "not_found" });
  }
  for (const answer of [get({ account: null }), put(null, { account: null })]) {
    expect(answer).toEqual({ error: "unauthorized" });
  }
  expect(get()).toEqual(kept);
  expect(put(null)).toEqual(NOTHING);
  expect(get()).toEqual(NOTHING);
});
