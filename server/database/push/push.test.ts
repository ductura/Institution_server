import { describe, expect, it } from "vitest";

import type { WithActor } from "../index.ts";

import { createPushQueue, createPushStore, type PushQueuePool } from "./index.ts";

type Call = {
  text: string;
  values?: readonly unknown[] | undefined;
  token: string | null | undefined;
};

/** A withActor whose transaction answers `rows`, or throws `error`. */
function fakeActor(rows: object[] | Error) {
  const calls: Call[] = [];
  const withActor = (async (token, fn) =>
    fn({
      async query(text: string, values?: readonly unknown[]) {
        calls.push({ text, values, token });
        if (rows instanceof Error) throw rows;
        return { rows: rows as never[], rowCount: rows.length };
      },
    })) as WithActor;
  return { withActor, calls };
}

const coded = (code: string) => Object.assign(new Error("refused"), { code });
const SUB = {
  endpoint: "https://fcm.googleapis.com/fcm/send/demo-1",
  p256dh: `B${"A".repeat(86)}`,
  auth: "A".repeat(22),
};

describe("push store", () => {
  it("subscribes through the RPC with the token and the three values only", async () => {
    const { withActor, calls } = fakeActor([{}]);
    const store = createPushStore(withActor);
    expect(await store.subscribe("demo-token", SUB)).toEqual({ status: "ok" });
    expect(calls).toEqual([
      {
        text: "SELECT institution.subscribe_push($1, $2, $3)",
        values: [SUB.endpoint, SUB.p256dh, SUB.auth],
        token: "demo-token",
      },
    ]);
  });

  it("maps ZD401 and ZD422 to outcomes and throws anything else", async () => {
    expect(await createPushStore(fakeActor(coded("ZD401")).withActor).subscribe("t", SUB)).toEqual({
      status: "unauthorized",
    });
    expect(
      await createPushStore(fakeActor(coded("ZD422")).withActor).unsubscribe("t", "x"),
    ).toEqual({ status: "invalid_input" });
    await expect(
      createPushStore(fakeActor(coded("ZD403")).withActor).preferences("t"),
    ).rejects.toThrow("refused");
    await expect(
      createPushStore(fakeActor(new Error("boom")).withActor).subscribe("t", SUB),
    ).rejects.toThrow("boom");
  });

  it("reads the switches as camelCase and refuses an unexpected row", async () => {
    const good = fakeActor([{ revision: true, deadline: false, mentorComment: true }]);
    expect(await createPushStore(good.withActor).preferences("t")).toEqual({
      status: "ok",
      preferences: { revision: true, deadline: false, mentorComment: true },
    });
    await expect(
      createPushStore(
        fakeActor([{ revision: "yes", deadline: false, mentorComment: true }]).withActor,
      ).preferences("t"),
    ).rejects.toThrow("unexpected push preferences");
    await expect(createPushStore(fakeActor([]).withActor).preferences("t")).rejects.toThrow(
      "unexpected push preferences",
    );
  });

  it("writes the switches and refuses an answer that is not what was written", async () => {
    const good = fakeActor([{ revision: false, deadline: true, mentorComment: false }]);
    const prefs = { revision: false, deadline: true, mentorComment: false };
    expect(await createPushStore(good.withActor).setPreferences("t", prefs)).toEqual({
      status: "ok",
      preferences: prefs,
    });
    expect(good.calls[0]?.values).toEqual([false, true, false]);
    const other = fakeActor([{ revision: true, deadline: true, mentorComment: false }]);
    await expect(createPushStore(other.withActor).setPreferences("t", prefs)).rejects.toThrow(
      "unconfirmed push preferences",
    );
  });
});

function fakePool(rows: object[]) {
  const calls: { text: string; values?: unknown[] | undefined }[] = [];
  const pool = {
    async query(text: string, values?: unknown[]) {
      calls.push({ text, values });
      return { rows };
    },
  } as unknown as PushQueuePool;
  return { pool, calls };
}

const ROW = {
  deliveryId: "00000000-0000-4000-8000-000000000001",
  endpoint: SUB.endpoint,
  p256dh: SUB.p256dh,
  auth: SUB.auth,
  category: "revision",
  notificationId: "11111111-1111-4111-8111-111111111111",
  attempts: 1,
};

describe("push queue", () => {
  it("claims through the worker RPC and maps the rows", async () => {
    const { pool, calls } = fakePool([ROW]);
    expect(await createPushQueue(pool).claim(20)).toEqual([
      {
        deliveryId: ROW.deliveryId,
        endpoint: ROW.endpoint,
        p256dh: ROW.p256dh,
        auth: ROW.auth,
        category: "revision",
        notificationId: ROW.notificationId,
        attempts: 1,
      },
    ]);
    expect(calls[0]?.values).toEqual([20]);
    expect(calls[0]?.text).toContain("app.worker_claim_push_deliveries");
  });

  it("refuses a bad limit before any statement and an unexpected row after", async () => {
    const { pool, calls } = fakePool([ROW]);
    await expect(createPushQueue(pool).claim(0)).rejects.toThrow(RangeError);
    await expect(createPushQueue(pool).claim(101)).rejects.toThrow(RangeError);
    await expect(createPushQueue(pool).claim(1.5)).rejects.toThrow(RangeError);
    expect(calls).toEqual([]);
    for (const bad of [
      { ...ROW, category: "grade" },
      { ...ROW, notificationId: "NOT-A-UUID" },
      { ...ROW, deliveryId: 7 },
      { ...ROW, attempts: "1" },
    ])
      await expect(createPushQueue(fakePool([bad]).pool).claim(1)).rejects.toThrow(
        "unexpected push delivery",
      );
  });

  it("records an outcome and refuses an unknown one or a bad id", async () => {
    const { pool, calls } = fakePool([{ recorded: true }]);
    expect(await createPushQueue(pool).record(ROW.deliveryId, "gone")).toBe(true);
    expect(calls[0]?.values).toEqual([ROW.deliveryId, "gone"]);
    await expect(createPushQueue(pool).record(ROW.deliveryId, "expired" as never)).rejects.toThrow(
      RangeError,
    );
    await expect(createPushQueue(pool).record("x", "sent")).rejects.toThrow(RangeError);
    await expect(
      createPushQueue(fakePool([{ recorded: 1 }]).pool).record(ROW.deliveryId, "sent"),
    ).rejects.toThrow("unexpected push record");
  });

  it("counts the deadline reminders", async () => {
    expect(await createPushQueue(fakePool([{ made: 3 }]).pool).deadlineReminders()).toBe(3);
    await expect(createPushQueue(fakePool([]).pool).deadlineReminders()).rejects.toThrow(
      "unexpected deadline reminder count",
    );
  });
});
