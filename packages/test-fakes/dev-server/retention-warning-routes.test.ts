// NF-S-ROK-BRISANJA-SRV on the dev fake server, with a shifted clock: a work 29 days before its
// deletion gives one notification, 31 days before none, a work whose date has passed or whose
// submission is gone none; reading again makes no second one. Without a number of days (D-30
// open) there is none at all.
import { afterEach, describe, expect, it, vi } from "vitest";

import { createState, IDS } from "./index.ts";
import { setRetentionDays } from "./retention-warning-routes.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const PATH = "/api/v1/notifications/retention-warnings";
const DAY_MS = 86_400_000;
const KEPT_DAYS = 60;
const SUBMITTED = Date.parse("2026-03-02T10:00:00.000Z");

type Page = {
  notifications: {
    id: string;
    kind: string;
    targetId: string;
    documentId: string;
    deletesAt: string;
  }[];
  nextBefore: string | null;
};

function setUp(days: number | null) {
  const state = createState();
  const work = state.works.find((w) => w.documentId === IDS.document)!;
  // Only the time of the submission is read; the rest of the receipt does not matter here.
  work.submissionReceipt = {
    payload: { requestedAt: new Date(SUBMITTED).toISOString() },
  } as unknown as typeof work.submissionReceipt;
  setRetentionDays(state, days);
  return { state, work };
}

/** The student's list read at a day counted from the submission. */
async function readAt(state: ReturnType<typeof createState>, day: number) {
  vi.setSystemTime(SUBMITTED + day * DAY_MS);
  const student = await signIn(state, "student");
  const answer = await send(state, PATH, { headers: student });
  expect(answer.status).toBe(200);
  expect(contractProblems("notifications.retention-warnings.list.get", answer)).toEqual([]);
  return (answer.json as Page).notifications;
}

describe("retention warnings", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("gives none while no number of days is set", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { state } = setUp(null);
    expect(await readAt(state, KEPT_DAYS - 29)).toEqual([]);
  });

  it("gives none 31 days before, one 29 days before, once, and none once passed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { state, work } = setUp(KEPT_DAYS);
    expect(await readAt(state, KEPT_DAYS - 31)).toEqual([]);

    const due = await readAt(state, KEPT_DAYS - 29);
    expect(due).toHaveLength(1);
    expect(due[0]).toMatchObject({
      kind: "retention_warning",
      targetId: work.assignmentId,
      documentId: IDS.document,
      deletesAt: new Date(SUBMITTED + KEPT_DAYS * DAY_MS).toISOString(),
    });

    const again = await readAt(state, KEPT_DAYS - 28);
    expect(again.map((n) => n.id)).toEqual([due[0]!.id]);

    expect(await readAt(state, KEPT_DAYS + 1)).toEqual([]);
  });

  it("gives none for a work without its submission any more", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { state, work } = setUp(KEPT_DAYS);
    expect(await readAt(state, KEPT_DAYS - 29)).toHaveLength(1);
    work.submissionReceipt = null;
    expect(await readAt(state, KEPT_DAYS - 28)).toEqual([]);
  });

  it("is only the owner's: another account sees none and cannot read it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { state } = setUp(KEPT_DAYS);
    const [own] = await readAt(state, KEPT_DAYS - 29);
    const teacher = await signIn(state, "nastavnik");
    const list = await send(state, PATH, { headers: teacher });
    expect((list.json as Page).notifications).toEqual([]);
    const cursor = await send(state, PATH, { headers: teacher, query: `?before=${own!.id}` });
    expect(cursor.status).toBe(404);
  });
});
