// ARH-S9b: which RPC keeps an uploaded version, and when the port says it was kept already. The
// access and the refusals are in server/http/import/milestone-versions.integration.test.ts. All
// values are invented.
import { expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";

import { createMilestoneVersions } from "./index.ts";

const AT = new Date("2026-12-08T20:21:37.512Z");
const INPUT = {
  documentId: "izmisljeni-rad",
  milestoneId: "5d1e2f3a-4b5c-4d6e-8f70-819a2b3c4d5e",
  versionId: "6e2f3a4b-5c6d-4e7f-8a81-92ab3c4d5e6f",
  fileFormat: "docx",
  rawByteLength: 1024,
  content: "{}",
  contentSha256: "a".repeat(64),
} as const;

function scripted(row: Record<string, unknown>) {
  const query = vi.fn<ActorTransaction["query"]>();
  query.mockResolvedValueOnce({ rows: [row], rowCount: 1 } as never);
  const withActor: WithActor = (_token, run) => run({ query: query as ActorTransaction["query"] });
  return { query, port: createMilestoneVersions(withActor) };
}

it("ARH-S9b: a version with an id from a request key asks whether it was kept already", async () => {
  for (const replayed of [false, true]) {
    const { query, port } = scripted({ outcome: "prepared", preparedAt: AT, replayed });
    expect(await port.prepare("t", { ...INPUT, once: true })).toEqual({
      status: "prepared",
      preparedAt: AT.toISOString(),
      ...(replayed ? { replayed: true } : {}),
    });
    expect(query.mock.calls[0]![0]).toContain("collaboration.prepare_milestone_version_once($1");
    expect(query.mock.calls[0]![1]).toEqual(Object.values(INPUT));
  }
});

it("ARH-S9b: without a request key the version is kept as before", async () => {
  for (const once of [undefined, false]) {
    const { query, port } = scripted({ outcome: "prepared", preparedAt: AT });
    const input = once === undefined ? INPUT : { ...INPUT, once };
    expect(await port.prepare("t", input)).toEqual({
      status: "prepared",
      preparedAt: AT.toISOString(),
    });
    expect(query.mock.calls[0]![0]).toContain("collaboration.prepare_milestone_version($1");
  }
});

it("ARH-S9b: an id of an earlier request with other content (ZD409) is invalid; the route declares no 409", async () => {
  const withActor: WithActor = () =>
    Promise.reject(Object.assign(new Error("izmišljeno"), { code: "ZD409" }));
  expect(await createMilestoneVersions(withActor).prepare("t", { ...INPUT, once: true })).toEqual({
    status: "invalid",
  });
});
