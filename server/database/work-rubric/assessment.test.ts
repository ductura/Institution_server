// The publication of an assessment over a fake withActor: which statement each combination of
// arguments calls, the refusals as outcomes, every row checked. Every value is invented.
import { describe, expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";
import { createAssessmentPublication } from "./assessment.ts";

const TOKEN = "izmisljeni-token-nastavnika-000000000000001";
const DOCUMENT = "izmisljeni-rad-0001";
const SUBMISSION = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c01";
const KEY = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c02";
const LAST = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c03";
const ID = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c04";
const AT = new Date("2026-12-22T08:00:00.000Z");
const FN = "collaboration.publish_assessment";
const INPUT = {
  rubricVersion: 3,
  selectedLevels: [{ criterionId: "ton", level: 2 as const }],
  feedback: "Izmišljeno obrazloženje.",
};
const CONTENT = [INPUT.rubricVersion, JSON.stringify(INPUT.selectedLevels), INPUT.feedback];
const ROW = {
  id: ID,
  version: INPUT.rubricVersion,
  levels: INPUT.selectedLevels,
  feedback: INPUT.feedback,
  replaces: LAST,
  published: AT,
};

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
  return { store: createAssessmentPublication(withRefs(withActor)), seen };
}

describe("publish", () => {
  it.each([
    ["without a comparison", {}, undefined, `${FN}($1,`, []],
    [
      "for a submission",
      { expectedSubmissionId: SUBMISSION },
      undefined,
      `${FN}_for_submission($1,`,
      [SUBMISSION],
    ],
    [
      "over the publication shown",
      { expectedPublicationId: LAST },
      undefined,
      `${FN}_expecting($1,`,
      [false, null, true, LAST],
    ],
    [
      "over no publication, for no submission",
      { expectedSubmissionId: null, expectedPublicationId: null },
      undefined,
      `${FN}_expecting($1,`,
      [true, null, true, null],
    ],
    ["with a key alone", {}, KEY, `${FN}_with_key($1,`, [KEY, false, null, false, null]],
    [
      "with a key and both comparisons",
      { expectedSubmissionId: SUBMISSION, expectedPublicationId: LAST },
      KEY,
      `${FN}_with_key($1,`,
      [KEY, true, SUBMISSION, true, LAST],
    ],
  ] as const)("calls its own statement %s", async (_name, shown, key, statement, compared) => {
    const { store, seen } = fake([ROW]);
    expect(await store.publish(TOKEN, DOCUMENT, { ...INPUT, ...shown }, key)).toEqual({
      kind: "ok",
      value: { ...INPUT, id: ID, replaces: LAST, publishedAt: AT.toISOString() },
    });
    expect(seen).toEqual([
      {
        token: TOKEN,
        sql: expect.stringContaining(statement),
        values: [DOCUMENT, ...compared, ...CONTENT],
      },
    ]);
  });

  // OC-8, OC-133
  const EXPLANATIONS = [
    { criterionId: "ton", explanation: "Izmišljeni tekst.", notApplicable: false },
    { criterionId: "izvori", explanation: "Izmišljeni razlog.", notApplicable: true },
  ];
  const EXPLAINED = { ...ROW, explanations: EXPLANATIONS };

  it.each([
    ["texts", { criterionExplanations: EXPLANATIONS }, undefined, null, EXPLANATIONS, false],
    [
      "texts, a key and an unconfirmed gap",
      { criterionExplanations: EXPLANATIONS, unassessedConfirmed: false },
      KEY,
      KEY,
      EXPLANATIONS,
      true,
    ],
    ["a confirmed gap alone", { unassessedConfirmed: true }, undefined, null, null, false],
    [
      "an empty list and an unconfirmed gap",
      { criterionExplanations: [], unassessedConfirmed: false },
      undefined,
      null,
      null,
      true,
    ],
  ] as const)("passes on %s", async (_name, extra, key, sent, texts, all) => {
    const { store, seen } = fake([texts === null ? { ...ROW, explanations: null } : EXPLAINED]);
    expect(await store.publish(TOKEN, DOCUMENT, { ...INPUT, ...extra }, key)).toEqual({
      kind: "ok",
      value: {
        ...INPUT,
        id: ID,
        replaces: LAST,
        publishedAt: AT.toISOString(),
        ...(texts === null ? {} : { criterionExplanations: texts }),
      },
    });
    expect(seen).toEqual([
      {
        token: TOKEN,
        sql: expect.stringContaining(`${FN}_explained($1,`),
        values: [
          DOCUMENT,
          sent,
          false,
          null,
          false,
          null,
          ...CONTENT,
          texts === null ? null : JSON.stringify(texts),
          all,
        ],
      },
    ]);
  });

  it("an empty list alone is a publication without texts", async () => {
    const { store, seen } = fake([ROW]);
    await store.publish(TOKEN, DOCUMENT, { ...INPUT, criterionExplanations: [] });
    expect(seen[0]!.sql).toContain(`${FN}($1,`);
  });

  it("accepts texts alone, and no row whose texts have another shape", async () => {
    const alone = { ...EXPLAINED, levels: [], feedback: null };
    const input = {
      rubricVersion: 3,
      selectedLevels: [],
      feedback: null,
      criterionExplanations: EXPLANATIONS,
    };
    expect(await fake([alone]).store.publish(TOKEN, DOCUMENT, input)).toMatchObject({
      kind: "ok",
      value: input,
    });
    const [first] = EXPLANATIONS;
    for (const explanations of [
      [],
      {},
      [first, first],
      [null],
      [{ ...first, criterionId: "Nije Id" }],
      [{ ...first, explanation: "" }],
      [{ ...first, explanation: "a".repeat(2001) }],
      [{ ...first, notApplicable: null }],
      [{ criterionId: "ton", explanation: "Izmišljeno." }],
    ]) {
      expect(
        await fake([{ ...EXPLAINED, explanations }]).store.publish(TOKEN, DOCUMENT, input),
      ).toEqual({ kind: "unavailable" });
    }
  });

  it("does not pass on a missing row or a row of another shape", async () => {
    for (const answer of [
      [],
      [ROW, ROW],
      [{ ...ROW, id: "nije-uuid" }],
      [{ ...ROW, levels: null }],
    ]) {
      expect(await fake(answer).store.publish(TOKEN, DOCUMENT, INPUT, KEY)).toEqual({
        kind: "unavailable",
      });
    }
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "forbidden"],
    ["ZD409", "conflict"],
    ["ZD422", "invalid"],
    ["XX000", "unavailable"],
  ])("answers %s as %s", async (code, kind) => {
    const { store } = fake(Object.assign(new Error("izmišljeno"), { code }));
    expect(await store.publish(TOKEN, DOCUMENT, INPUT, KEY)).toEqual({ kind });
  });
});
