// The publication of the conclusion over a fake withActor: which statement each combination of
// arguments calls, the refusals as outcomes, every row checked. Every value is invented.
import { describe, expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";
import { createWorkConclusions } from "./index.ts";

const TOKEN = "izmisljeni-token-nastavnika-000000000000001";
const DOCUMENT = "izmisljeni-rad-0001";
const SUBMISSION = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c01";
const KEY = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c02";
const AT = new Date("2026-12-22T08:00:00.000Z");
const TEXT = "Izmišljeni osvrt.";
const FN = "collaboration.publish_work_conclusion";

type Seen = { token: unknown; sql: string; values: readonly unknown[] };

function fake(answer: unknown[] | Error) {
  const seen: Seen[] = [];
  const withActor = (async (token, fn) =>
    fn({
      async query(sql: string, values: readonly unknown[] = []) {
        seen.push({ token, sql, values });
        if (answer instanceof Error) throw answer;
        return { rows: answer, rowCount: answer.length };
      },
    } as unknown as ActorTransaction)) as WithActor;
  return { store: createWorkConclusions(withRefs(withActor)), seen };
}

// The database answers snake_case keys; built from pairs (naming-convention).
const row = (draft: string | null, published: string | null) =>
  Object.fromEntries([
    ["draft_body", draft],
    ["draft_updated_at", draft === null ? null : AT],
    ["published_body", published],
    ["published_at", published === null ? null : AT],
  ]);
const published = { text: TEXT, publishedAt: AT.toISOString() };

describe("publish", () => {
  it.each([
    ["without a submission", [], `${FN}($1)`, [DOCUMENT]],
    ["for a submission", [SUBMISSION], `${FN}_for_submission($1,`, [DOCUMENT, SUBMISSION]],
    ["for none", [null], `${FN}_for_submission($1,`, [DOCUMENT, null]],
    [
      "with a key",
      [SUBMISSION, KEY],
      `${FN}_for_submission_with_key($1,`,
      [DOCUMENT, KEY, SUBMISSION],
    ],
    [
      "with a key for none",
      [null, KEY],
      `${FN}_for_submission_with_key($1,`,
      [DOCUMENT, KEY, null],
    ],
  ] as const)("calls its own statement %s", async (_name, args, statement, values) => {
    const { store, seen } = fake([row(TEXT, TEXT)]);
    expect(await store.publish(TOKEN, DOCUMENT, ...args)).toEqual({
      status: "ok",
      view: { draft: { text: TEXT, updatedAt: AT.toISOString() }, published },
    });
    expect(seen).toEqual([{ token: TOKEN, sql: expect.stringContaining(statement), values }]);
  });

  it("accepts a repeat whose draft is gone, but never an answer without a publication", async () => {
    expect(await fake([row(null, TEXT)]).store.publish(TOKEN, DOCUMENT, SUBMISSION, KEY)).toEqual({
      status: "ok",
      view: { draft: null, published },
    });
    for (const answer of [[row(TEXT, null)], []]) {
      expect(await fake(answer).store.publish(TOKEN, DOCUMENT, SUBMISSION, KEY)).toEqual({
        status: "unavailable",
      });
    }
  });

  it("refuses a key without a submission before the database", async () => {
    const { store, seen } = fake([row(TEXT, TEXT)]);
    expect(await store.publish(TOKEN, DOCUMENT, undefined, KEY)).toEqual({ status: "unavailable" });
    expect(seen).toEqual([]);
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "not_found"],
    ["ZD409", "conflict"],
    ["ZD422", "invalid"],
    ["XX000", "unavailable"],
  ])("answers %s as %s", async (code, status) => {
    const { store } = fake(Object.assign(new Error("izmišljeno"), { code }));
    expect(await store.publish(TOKEN, DOCUMENT, SUBMISSION, KEY)).toEqual({ status });
  });
});
