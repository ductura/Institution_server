// The fake notes on named versions (ED-POB-54-SRV) answer as
// collaboration.list_version_notes and set_version_note do: only the owner,
// only a version with a name, and the last write stays. Every value is invented.
import { expect, it } from "vitest";

import type { State } from "./state.ts";
import { VERSIONS_HANDLERS } from "./versions-routes.ts";

const STUDENT = { id: "izmisljeni-student-1" };
const documentId = "izmisljeni-rad-0001";
const state = {
  works: [{ documentId, studentId: STUDENT.id, revision: 4, submittedAt: null }],
} as unknown as State;

const call = (route: string, input: object) =>
  (VERSIONS_HANDLERS as Record<string, (input: unknown) => unknown>)[route]!({
    state,
    account: STUDENT,
    params: { documentId, revision: "4" },
    query: {},
    ...input,
  });
const put = (note: string | null, input: object = {}) =>
  call("work.version-note.put", { body: { note }, ...input });
const list = (input: object = {}) => call("work.version-notes.get", input);
const page = (...notes: object[]) => ({ status: 200, body: { notes, nextBeforeRevision: null } });

it("keeps, changes and deletes the owner's note on a named version", () => {
  expect(put("Uvod")).toEqual({ error: "not_found" });
  call("work.checkpoints.post", { body: { name: "Prije Analize" } });
  expect(put("Uvod")).toEqual({ status: 200, body: { revision: 4, note: "Uvod" } });
  put("Novi\ntekst");
  expect(list()).toEqual(page({ revision: 4, note: "Novi\ntekst" }));
  expect(list({ query: { beforeRevision: "4" } })).toEqual(page());

  const other = { account: { id: "izmisljeni-nastavnik-1" } };
  expect(put("Tuđa", other)).toEqual({ error: "not_found" });
  expect(list(other)).toEqual({ error: "not_found" });
  expect(list({ account: null })).toEqual({ error: "unauthorized" });
  expect(put("c\u030c")).toEqual({ error: "invalid_input" });

  expect(put(null, other)).toEqual({ error: "not_found" });
  expect(put(null, { params: { documentId, revision: "9" } })).toMatchObject({ status: 200 });
  expect(put(null)).toEqual({ status: 200, body: { revision: 4, note: null } });
  expect(list()).toEqual(page());
});
