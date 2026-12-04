// SRV-OBAV-ARHIVA-MENTOR: the mentorship list gives the archive and the snooze of each notice, read
// with withStates (server/database/notifications/states.ts) in one call, in the transaction of the
// list itself, by the notification id and never the mentorship. A fake transaction; every value
// is invented.
import { describe, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";

import { createMentorshipConsultationStore } from "./index.ts";

const ids = (n: number) =>
  Array.from(
    { length: n },
    (_, i) => `00000000-0000-4000-8000-0000000a${String(i).padStart(4, "0")}`,
  );
const target = (id: string) => id.replace("0000000a", "0000000b");
const AT = new Date("2026-12-04T08:00:00.000Z");
const UNTIL = new Date("2026-12-05T07:00:00.000Z");

// A row as the database names its columns.
const notice = (id: string, readAt: Date | null = null) =>
  Object.fromEntries([
    ["id", id],
    ["mentorship_id", target(id)],
    ["work_type", "master_thesis"],
    ["topic", "Izmišljena tema"],
    ["given_name", "Izmišljena"],
    ["family_name", "Mentorica"],
    ["created_at", AT],
    ["read_at", readAt],
  ]);

function fake(...answers: (unknown[] | Error)[]) {
  const query = vi.fn<ActorTransaction["query"]>();
  for (const answer of answers)
    if (answer instanceof Error) query.mockRejectedValueOnce(answer);
    else query.mockResolvedValueOnce({ rows: answer as never[], rowCount: answer.length });
  const transactions: unknown[] = [];
  const withActor: WithActor = (token, run) => {
    const tx = { query: query as ActorTransaction["query"] };
    transactions.push(tx);
    return run(tx);
  };
  return { store: createMentorshipConsultationStore(withActor), query, transactions };
}

describe("the mentorship notices carry their state", () => {
  it("reads all states with one call by notification id, keeps the order and reads a missing one as none", async () => {
    const [a, b, c] = ids(3) as [string, string, string];
    const { store, query, transactions } = fake(
      [notice(a), notice(b, AT), notice(c)],
      // The database's order is not the page's; c is not among them.
      [
        { id: b, archivedAt: AT, snoozedUntil: null },
        { id: a, archivedAt: null, snoozedUntil: UNTIL },
      ],
    );
    const rows = await store.notifications("token", null);
    expect(rows.map((r) => [r.id, r.targetId, r.readAt, r.archivedAt, r.snoozedUntil])).toEqual([
      [a, target(a), null, null, UNTIL.toISOString()],
      [b, target(b), AT.toISOString(), AT.toISOString(), null],
      [c, target(c), null, null, null],
    ]);
    expect(query).toHaveBeenCalledTimes(2);
    expect(transactions).toHaveLength(1);
    expect(query.mock.calls[1]?.[0]).toContain("institution.notification_states($1::uuid[])");
    expect(query.mock.calls[1]?.[1]).toEqual([[a, b, c]]);
  });

  it("51 notices (a page and the one that tells there is more) are still one state call", async () => {
    const all = ids(51);
    const { store, query } = fake(
      all.map((id) => notice(id)),
      [],
    );
    const rows = await store.notifications("token", all[0]!);
    expect(rows.map((r) => r.id)).toEqual(all);
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[0]?.[1]).toEqual([all[0]]);
    expect(query.mock.calls[1]?.[1]).toEqual([all]);
  });

  it("an empty page asks for no states", async () => {
    const { store, query } = fake([]);
    expect(await store.notifications("token", null)).toEqual([]);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a broken connection", new Error("veza")],
    ["a refusal code", Object.assign(new Error("odbijeno"), { code: "ZD422" })],
  ])(
    "%s of the state read is thrown without a code (503), never an empty inbox",
    async (_, error) => {
      const [a] = ids(1) as [string];
      const { store } = fake([notice(a)], error);
      const failure = await store.notifications("token", null).catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(Error);
      expect((failure as { code?: unknown }).code).toBeUndefined();
      expect((failure as Error).cause).toBe(error);
    },
  );

  it("a state that is not an instant is thrown, never sent", async () => {
    const [a] = ids(1) as [string];
    const { store } = fake([notice(a)], [{ id: a, archivedAt: "jučer", snoozedUntil: null }]);
    await expect(store.notifications("token", null)).rejects.toThrow();
  });
});
