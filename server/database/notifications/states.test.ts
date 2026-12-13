// SRV-OBAV-ARHIVA: each list adds the archive and the snooze of its rows from
// institution.notification_states, in the same transaction, and the changes turn the database's
// refusals into outcomes. A fake transaction; every value is invented.
import { describe, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";

import { createNotifications } from "./index.ts";

const A = "00000000-0000-4000-8000-000000002301";
const B = "00000000-0000-4000-8000-000000002302";
const AT = new Date("2026-12-03T08:00:00.000Z");

function fake(...answers: (unknown[] | Error)[]) {
  const query = vi.fn<ActorTransaction["query"]>();
  for (const answer of answers)
    if (answer instanceof Error) query.mockRejectedValueOnce(answer);
    else query.mockResolvedValueOnce({ rows: answer as never[], rowCount: answer.length });
  const tokens: unknown[] = [];
  const withActor: WithActor = (token, run) => (
    tokens.push(token),
    run({ query: query as ActorTransaction["query"] })
  );
  return { notifications: createNotifications(withActor), query, tokens };
}
const refusal = (code: string) => Object.assign(new Error("odbijeno"), { code });

describe("the lists give the state of each row", () => {
  it("reads the states of the page's ids and adds them; a row without one reads as none", async () => {
    const { notifications, query } = fake(
      [],
      [
        { id: A, kind: "comment_posted", targetId: B, createdAt: AT, readAt: null },
        { id: B, kind: "comment_posted", targetId: A, createdAt: AT, readAt: null },
      ],
      [{ id: B, archivedAt: AT, snoozedUntil: new Date("2026-12-04T07:00:00.000Z") }],
    );
    const rows = await notifications.list("token", null, 300);
    expect(rows.map(({ id, archivedAt, snoozedUntil }) => [id, archivedAt, snoozedUntil])).toEqual([
      [A, null, null],
      [B, AT.toISOString(), "2026-12-04T07:00:00.000Z"],
    ]);
    expect(query.mock.calls[2]?.[0]).toContain("institution.notification_states($1::uuid[])");
    expect(query.mock.calls[2]?.[1]).toEqual([[A, B]]);
  });

  it("an empty page asks for no states", async () => {
    const { notifications, query } = fake([]);
    expect(await notifications.listQuestionnaires("token", null)).toEqual([]);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("a state that is not an instant is thrown, never sent", async () => {
    const { notifications } = fake(
      [
        {
          id: A,
          kind: "message_posted",
          targetId: B,
          documentId: "d",
          slotId: null,
          createdAt: AT,
          readAt: null,
        },
      ],
      [{ id: A, archivedAt: "jučer", snoozedUntil: null }],
    );
    await expect(notifications.listMessagesAndSlots("token", null)).rejects.toThrow();
  });
});

describe("the changes", () => {
  it.each([
    ["ZD401", "unauthorized"],
    ["ZD403", "not_found"],
    ["ZD422", "invalid_input"],
  ])("%s is the outcome %s", async (code, outcome) => {
    expect(await fake(refusal(code)).notifications.archive("token", A)).toBe(outcome);
    expect(await fake(refusal(code)).notifications.restore("token", A)).toBe(outcome);
    expect(await fake(refusal(code)).notifications.snooze("token", A, AT)).toBe(outcome);
  });

  it("any other failure is thrown", async () => {
    await expect(fake(new Error("veza")).notifications.archive("token", A)).rejects.toThrow("veza");
  });

  it("the snooze passes the id and the instant", async () => {
    const { notifications, query, tokens } = fake([{}]);
    expect(await notifications.snooze("token", A, AT)).toBe("changed");
    expect(tokens).toEqual(["token"]);
    expect(query.mock.calls[0]).toEqual([
      "SELECT institution.snooze_notification($1::uuid, $2::timestamptz)",
      [A, AT.toISOString()],
    ]);
  });

  it("the muted kinds come back in the kept order; another answer is thrown", async () => {
    const kinds = ["deadline_reminder", "questionnaire_opened"];
    // NF-N-OBAV-SRV: the published put reads the set in force first (none muted here).
    expect(
      await fake([], [{ kinds: [] }], [{ kinds }]).notifications.setMutedKinds("token", [
        "questionnaire_opened",
        "deadline_reminder",
      ]),
    ).toEqual({ status: "read", kinds });
    await expect(
      fake([], [{ kinds: [] }], [{ kinds: ["deadline_reminder"] }]).notifications.setMutedKinds(
        "token",
        kinds,
      ),
    ).rejects.toThrow("unconfirmed");
    await expect(
      fake([{ kinds: ["email_digest"] }]).notifications.mutedKinds("token"),
    ).rejects.toThrow();
    expect(await fake(refusal("ZD422")).notifications.setMutedKinds("token", ["x"])).toEqual({
      status: "invalid_input",
    });
    expect(await fake(refusal("ZD401")).notifications.mutedKinds("token")).toEqual({
      status: "unauthorized",
    });
  });
});

// NF-N-OBAV-SRV: the published pair (notifications.muted-kinds.*) neither shows nor drops the kinds
// of the work-events list; the -all pair reads and writes every kind.
describe("the muted kinds over the newer kinds", () => {
  const newer = ["submission_received", "mentorship_requested"];
  const all = ["deadline_reminder", "submission_received", "mentorship_requested"];

  it("the published read leaves the newer kinds out; the -all read gives them", async () => {
    expect(await fake([{ kinds: all }]).notifications.mutedKinds("token")).toEqual({
      status: "read",
      kinds: ["deadline_reminder"],
    });
    expect(await fake([{ kinds: all }]).notifications.mutedKindsAll("token")).toEqual({
      status: "read",
      kinds: all,
    });
  });

  it("the published write keeps the newer kinds muted and answers without them", async () => {
    const { notifications, query } = fake(
      [],
      [{ kinds: ["deadline_reminder", ...newer] }],
      [{ kinds: ["questionnaire_opened", ...newer] }],
    );
    expect(await notifications.setMutedKinds("token", ["questionnaire_opened"])).toEqual({
      status: "read",
      kinds: ["questionnaire_opened"],
    });
    // First the lock of the account's set, then the read, then the write.
    expect(String(query.mock.calls[0]?.[0])).toContain("pg_advisory_xact_lock");
    expect(query.mock.calls[2]).toEqual([
      "SELECT institution.set_muted_notification_kinds($1::text[]) AS kinds",
      [["questionnaire_opened", ...newer]],
    ]);
  });

  it("the -all write replaces every kind in one query", async () => {
    const { notifications, query } = fake([{ kinds: ["revision_sent"] }]);
    expect(await notifications.setMutedKindsAll("token", ["revision_sent"])).toEqual({
      status: "read",
      kinds: ["revision_sent"],
    });
    expect(query).toHaveBeenCalledTimes(1);
    await expect(
      fake([{ kinds: [] }]).notifications.setMutedKindsAll("token", newer),
    ).rejects.toThrow("unconfirmed");
  });
});

// POST-SRV-OBAVIJESTI-KANALI: the inbox passes the caller's chosen reminder days to the generator.
describe("the inbox follows the chosen reminder days", () => {
  const daysPassed = async (rows: unknown[]) => {
    const { notifications, query } = fake(rows, []);
    expect(await notifications.list("token", null, 300)).toEqual([]);
    expect(query.mock.calls[0]?.[0]).toContain("settings.read_values('personal', NULL)");
    expect(query.mock.calls[0]?.[0]).toContain("'notifications.reminder_offsets'");
    expect(query.mock.calls[1]?.[0]).toContain(
      "institution.list_notifications($1, $2, $3::integer[])",
    );
    return query.mock.calls[1]?.[1];
  };

  it("passes the days of the stored value, in the same transaction", async () => {
    expect(await daysPassed([{ value: "off" }])).toEqual([null, 300, []]);
    expect(await daysPassed([{ value: "7" }])).toEqual([null, 300, [7]]);
    expect(await daysPassed([{ value: "1_3_7" }])).toEqual([null, 300, [1, 3, 7]]);
  });

  it("uses the catalogue's default without a row, and no days for a value outside the list", async () => {
    expect(await daysPassed([])).toEqual([null, 300, [1, 3]]);
    expect(await daysPassed([{ value: "2" }])).toEqual([null, 300, []]);
    expect(await daysPassed([{ value: null }])).toEqual([null, 300, []]);
  });
});
