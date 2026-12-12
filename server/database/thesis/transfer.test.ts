// NF-A-MENTOR-PRIJENOS-SRV: the adapter of the mentorship transfer over a scripted transaction
// (the SQL and parameters each call sends, the mapping of rows, refusals of rows of an unexpected
// shape) and the contract shapes it feeds. The database itself is
// db/main/tests/345-mentorship-transfer.sql. Every id, name and work is invented.
import { describe, expect, it } from "vitest";

import type { WithActor } from "../index.ts";

import { createMentorshipTransferStore } from "./transfer.ts";

const FROM = "00000000-0000-4000-8000-0000023043a1";
const TO = "00000000-0000-4000-8000-0000023043a2";
const MENTORSHIP = "00000000-0000-4000-8000-0000023043b1";
const NOTICE = "00000000-0000-4000-8000-0000023043c1";
const AT = new Date("2026-12-12T09:00:00.000Z");

/** A withActor that answers each statement with the next rows, or throws `error`. */
function scripted(answers: Record<string, unknown>[][], error?: unknown) {
  const calls: { text: string; values: readonly unknown[] }[] = [];
  const withActor = (async (_token, fn) =>
    fn({
      query: async (text: string, values: readonly unknown[] = []) => {
        calls.push({ text, values });
        if (error !== undefined) throw error;
        const rows = answers.shift() ?? [];
        return { rows, rowCount: rows.length };
      },
    } as never)) as WithActor;
  return { store: createMentorshipTransferStore(withActor), calls };
}

const PREVIEW = {
  mentorships: [
    { mentorshipId: MENTORSHIP, workType: "master_thesis", startedAt: "2026-10-01T08:00:00.000Z" },
  ],
  committees: [{ documentId: "izmisljeni-rad-01", role: "chair" }],
  courses: [{ courseId: TO, name: "Izmišljeni kolegij", academicYear: "2026/2027", holder: false }],
};

describe("the preview", () => {
  it("asks the definer for the person in the path and answers its three lists", async () => {
    const { store, calls } = scripted([[{ found: true, ...PREVIEW }]]);
    const preview = await store.preview("token", FROM);
    expect(preview).toEqual(PREVIEW);
    expect(calls).toEqual([
      { text: expect.stringContaining("app.mentorship_transfer_preview($1)"), values: [FROM] },
    ]);
  });

  it("answers null for a person who is not of the caller's institution", async () => {
    const { store } = scripted([[{ found: false, mentorships: [], committees: [], courses: [] }]]);
    expect(await store.preview("token", FROM)).toBeNull();
  });

  it.each([
    [[]],
    [[{ found: "true", ...PREVIEW }]],
    [[{ found: true, ...PREVIEW, courses: null }]],
    [
      [
        { found: true, ...PREVIEW },
        { found: true, ...PREVIEW },
      ],
    ],
  ])("refuses an answer of another shape: %j", async (rows) => {
    const { store } = scripted([rows]);
    await expect(store.preview("token", FROM)).rejects.toThrow(
      "invalid mentorship transfer preview",
    );
  });

  it("passes a database refusal on unchanged", async () => {
    const refusal = Object.assign(new Error("izmišljena greška"), { code: "ZD403" });
    const { store } = scripted([], refusal);
    await expect(store.preview("token", FROM)).rejects.toBe(refusal);
  });
});

describe("the transfer", () => {
  it("sends the person of the path and the new teacher, in that order", async () => {
    const { store, calls } = scripted([[{ transferId: NOTICE, mentorships: 2, committees: 1 }]]);
    expect(await store.transfer("token", FROM, TO)).toEqual({
      transferId: NOTICE,
      mentorships: 2,
      committees: 1,
    });
    expect(calls[0]?.text).toContain("app.transfer_mentorships($1, $2)");
    expect(calls[0]?.values).toEqual([FROM, TO]);
  });

  it("answers no transfer when there was nothing to move", async () => {
    const { store } = scripted([[{ transferId: null, mentorships: 0, committees: 0 }]]);
    expect(await store.transfer("token", FROM, TO)).toEqual({
      transferId: null,
      mentorships: 0,
      committees: 0,
    });
  });

  it.each([
    [[]],
    [[{ transferId: 7, mentorships: 0, committees: 0 }]],
    [[{ transferId: null, mentorships: "1", committees: 0 }]],
    [[{ transferId: null, mentorships: 0, committees: 0.5 }]],
  ])("refuses an answer of another shape: %j", async (rows) => {
    const { store } = scripted([rows]);
    await expect(store.transfer("token", FROM, TO)).rejects.toThrow(
      "invalid mentorship transfer result",
    );
  });
});

describe("the student's notices", () => {
  const row = {
    id: NOTICE,
    kind: "mentor_changed",
    targetId: MENTORSHIP,
    workType: "master_thesis",
    givenName: "Izmišljena",
    familyName: "Mentorica",
    createdAt: AT,
    readAt: null,
  };

  it("maps a row with the new mentor's name and its state, within the contract", async () => {
    const { store, calls } = scripted([
      [row],
      [{ id: NOTICE, archivedAt: null, snoozedUntil: null }],
    ]);
    const rows = await store.mentorChanges("token", null);
    expect(rows).toEqual([
      {
        id: NOTICE,
        kind: "mentor_changed",
        targetId: MENTORSHIP,
        workType: "master_thesis",
        mentorName: { givenName: "Izmišljena", familyName: "Mentorica" },
        createdAt: "2026-12-12T09:00:00.000Z",
        readAt: null,
        archivedAt: null,
        snoozedUntil: null,
      },
    ]);
    expect(calls[0]?.text).toContain("institution.list_mentor_change_notifications($1)");
    expect(calls[0]?.values).toEqual([null]);
    expect(calls[1]?.text).toContain("institution.notification_states");
  });

  it("gives a null name when the institution holds none, and passes the cursor on", async () => {
    const { store, calls } = scripted([[{ ...row, givenName: null, familyName: null }], []]);
    const [first] = await store.mentorChanges("token", NOTICE);
    expect(first?.mentorName).toBeNull();
    expect(calls[0]?.values).toEqual([NOTICE]);
  });

  it("reads no state for an empty page", async () => {
    const { store, calls } = scripted([[]]);
    expect(await store.mentorChanges("token", null)).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it("refuses a time that is not a time", async () => {
    const { store } = scripted([[{ ...row, createdAt: "jučer" }]]);
    await expect(store.mentorChanges("token", null)).rejects.toThrow(
      "invalid mentor change notification",
    );
  });
});
