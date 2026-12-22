import { describe, expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import { createCommentsPublishOnWorks } from "../comment-delay/index.ts";
import type { WithActor } from "../index.ts";
import { createTeacherWorkingCriteria } from "../teacher-working-criteria/index.ts";
import { createWorkConclusions } from "../work-conclusion/index.ts";
import { createWorkDefence } from "../work-defence/index.ts";
import { createExerciseRubricPublication, createWorkRubricAid } from "../work-rubric/index.ts";

// ARH-C1: one act of a teacher binds only the submission that teacher was shown. The comparison
// itself is in db/main/tests/428-assessment-expected-submission.sql and in the race tests.
const DOCUMENT = "izmisljeni-rad-0001";
/** The teacher names the work by its label; the statements get the work itself. */
const LABEL = "oznaka-rada-0001";
const LABELS = { [LABEL]: DOCUMENT, "oznaka-1": "b", "oznaka-2": "a" };
const ASSIGNMENT = "00000000-0000-4000-8000-0000000000c1";
const SEEN = "00000000-0000-4000-8000-000000000a01";
const HOLD = "collaboration.hold_shown_submission($1, $2::uuid)";

type Call = { readonly text: string; readonly values: readonly unknown[] };
type Shown = string | null | undefined;

function recorder(answer: (text: string) => object[] = () => []) {
  const calls: Call[] = [];
  const withActor: WithActor = async (_token, run) =>
    run({
      async query<Row>(text: string, values: readonly unknown[] = []) {
        calls.push({ text, values });
        const rows = answer(text) as Row[];
        return { rows, rowCount: rows.length };
      },
    });
  return { calls, withActor: withRefs(withActor, LABELS) };
}

const refusal = (code: string) => Object.assign(new Error("refused"), { code });
const holds = (calls: readonly Call[]) => calls.filter(({ text }) => text.includes(HOLD));

const ACTS: readonly [string, (withActor: WithActor, shown: Shown) => Promise<unknown>][] = [
  [
    "a defence step",
    (withActor, shown) =>
      createWorkDefence(withActor).act(
        "t",
        LABEL,
        {
          round: 1,
          after: 0,
          kind: "open",
          body: "Izmišljeno pitanje?",
          anchor: {
            nodeId: "blok-1",
            quote: "tvrdnja",
            prefix: "",
            suffix: "",
            startHint: 0,
            endHint: 7,
          },
          feedback: null,
        },
        shown,
      ),
  ],
  [
    "a conclusion draft",
    (withActor, shown) =>
      createWorkConclusions(withActor).saveDraft("t", LABEL, "Izmišljeni osvrt.", shown),
  ],
  [
    "a conclusion draft at a revision",
    (withActor, shown) =>
      createWorkConclusions(withActor).saveDraftAt("t", LABEL, "Izmišljeni osvrt.", null, shown),
  ],
  [
    "the passages of a rubric criterion",
    (withActor, shown) =>
      createWorkRubricAid(withActor).save(
        "t",
        LABEL,
        "ton",
        { kind: "passages", list: ["blok-1"] },
        shown,
      ),
  ],
  [
    "a working criterion",
    (withActor, shown) =>
      createTeacherWorkingCriteria(withActor).save("t", LABEL, "sources", 1, null, shown),
  ],
  [
    "an exercise rubric publication",
    (withActor, shown) =>
      createExerciseRubricPublication(withActor).publish(
        "t",
        LABEL,
        { rubricVersion: 1, selectedLevels: [{ criterionId: "ton", level: 2 }], feedback: null },
        shown,
      ),
  ],
];

describe.each(ACTS)("%s", (_name, act) => {
  it("compares nothing for a client that names no submission", async () => {
    const { calls, withActor } = recorder();
    await act(withActor, undefined).catch(() => undefined); // no rows: some acts reject the answer
    expect(calls.length).toBeGreaterThan(0);
    expect(holds(calls)).toEqual([]);
  });

  it.each([SEEN, null])("compares the shown submission %s before it writes", async (shown) => {
    const { calls, withActor } = recorder();
    await act(withActor, shown).catch(() => undefined);
    expect(calls[0]?.text).toContain(HOLD);
    expect(calls[0]?.values).toEqual([DOCUMENT, shown]);
    expect(holds(calls)).toHaveLength(1);
    expect(calls.length).toBeGreaterThan(1);
  });

  it("answers a conflict and writes nothing when another submission is live", async () => {
    const { calls, withActor } = recorder(() => {
      throw refusal("ZD409");
    });
    const answer = await act(withActor, SEEN);
    expect(Object.values(answer as object)).toContain("conflict");
    expect(calls).toHaveLength(1);
  });
});

describe("comments published on several works", () => {
  const publish = (withActor: WithActor, shown?: readonly (string | null)[]) =>
    createCommentsPublishOnWorks(withActor).publishOnWorks(
      "t",
      ASSIGNMENT,
      ["oznaka-1", "oznaka-2"],
      shown,
    );
  const works = () => [{ assignmentId: ASSIGNMENT, state: "submitted" }];

  it("compares every work in one order before the first one is published", async () => {
    const { calls, withActor } = recorder(works);
    await publish(withActor, [SEEN, null]).catch(() => undefined);
    expect(holds(calls).map(({ values }) => values)).toEqual([
      ["a", null],
      ["b", SEEN],
    ]);
    const first = calls.findIndex(({ text }) => text.includes(HOLD));
    expect(first).toBeGreaterThan(0); // the relation to the works is checked first
    expect(calls[first + 1]?.text).toContain(HOLD);
  });

  it("publishes nothing when one work has another submission", async () => {
    const { calls, withActor } = recorder((text) => {
      if (text.includes(HOLD)) throw refusal("ZD409");
      return works();
    });
    expect(await publish(withActor, [SEEN, null])).toEqual({ status: "conflict" });
    expect(calls.at(-1)?.text).toContain(HOLD);
  });

  it("compares nothing for a client that names no submissions", async () => {
    const { calls, withActor } = recorder(works);
    await publish(withActor).catch(() => undefined);
    expect(calls.length).toBeGreaterThan(0);
    expect(holds(calls)).toEqual([]);
  });
});
