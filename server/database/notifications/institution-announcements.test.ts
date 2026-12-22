// NF-A-OBAVIJEST-SRV: the adapter of institution.post_institution_announcement and of the
// recipient's list, over a fake transaction. What the database decides is proven in
// db/main/tests/358-institution-announcement.sql. Every id and text is invented.
import { describe, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";

import { createNotifications } from "./index.ts";

const ANNOUNCEMENT = "00000000-0000-4000-8000-000003574101";
const ANA = "00000000-0000-4000-8000-000000000104";
const DORA = "00000000-0000-4000-8000-000000000105";
const KEY = "0f0f0f0f-0000-4000-8000-0000000000ab";
const AT = new Date("2026-12-13T09:30:00.000Z");

function over(query: ReturnType<typeof vi.fn>) {
  const withActor: WithActor = (_token, run) =>
    run({ query: query as unknown as ActorTransaction["query"] });
  return createNotifications(withActor);
}
const posted = (rows: unknown[]) => vi.fn().mockResolvedValue({ rows, rowCount: rows.length });
const good = { id: ANNOUNCEMENT, recipientCount: 2, recipientIds: [ANA, DORA], createdAt: AT };
const DRAFT = { audience: "students", title: "Upisi", body: "Tekst." } as const;

describe("postInstitutionAnnouncement", () => {
  it("passes the audience, its year or course, the title and the text, in order", async () => {
    const query = posted([good]);
    const notifications = over(query);
    await notifications.postInstitutionAnnouncement("t", DRAFT);
    await notifications.postInstitutionAnnouncement("t", {
      audience: "study_year",
      studyYear: 2,
      title: "G",
      body: "T",
    });
    await notifications.postInstitutionAnnouncement("t", {
      audience: "course",
      courseId: ANNOUNCEMENT,
      title: "K",
      body: "T",
    });
    expect(String(query.mock.calls[0]?.[0])).toContain(
      "institution.post_institution_announcement($1, $2, $3::uuid, $4, $5)",
    );
    expect(query.mock.calls.map((call) => call[1])).toEqual([
      ["students", null, null, "Upisi", "Tekst."],
      ["study_year", 2, null, "G", "T"],
      ["course", null, ANNOUNCEMENT, "K", "T"],
    ]);
  });

  it("answers the counts and the accounts told, the time as ISO", async () => {
    expect(await over(posted([good])).postInstitutionAnnouncement("t", DRAFT)).toEqual({
      status: "sent",
      announcementId: ANNOUNCEMENT,
      recipientCount: 2,
      recipientIds: [ANA, DORA],
      createdAt: "2026-12-13T09:30:00.000Z",
    });
  });

  it.each([
    ["ZD401", "unauthorized"],
    ["ZD403", "forbidden"],
    ["ZD404", "not_found"],
    ["ZD422", "invalid_input"],
    // The request key with other content (ARH-S9b); the route declares no 409.
    ["ZD409", "invalid_input"],
  ])("reads %s as %s, never thrown", async (code, status) => {
    const query = vi.fn().mockRejectedValue(Object.assign(new Error("x"), { code }));
    expect(await over(query).postInstitutionAnnouncement("t", DRAFT)).toEqual({ status });
  });

  it("throws any other failure", async () => {
    const query = vi.fn().mockRejectedValue(Object.assign(new Error("x"), { code: "23505" }));
    await expect(over(query).postInstitutionAnnouncement("t", DRAFT)).rejects.toThrow("x");
  });

  it.each([
    ["no row", []],
    ["two rows", [good, good]],
    ["no recipient", [{ ...good, recipientCount: 0, recipientIds: [] }]],
    ["a count unlike the accounts", [{ ...good, recipientCount: 3 }]],
    ["an account that is no text", [{ ...good, recipientIds: [ANA, 5] }]],
    ["a count as text", [{ ...good, recipientCount: "2" }]],
    ["no time", [{ ...good, createdAt: "2026-12-13" }]],
    ["an invalid time", [{ ...good, createdAt: new Date(Number.NaN) }]],
  ])("throws for %s, so the transaction rolls back", async (_what, rows) => {
    await expect(over(posted(rows)).postInstitutionAnnouncement("t", DRAFT)).rejects.toThrow(
      "unexpected institution announcement result",
    );
  });
});

describe("listInstitutionAnnouncements", () => {
  it("reads the caller's own list with the cursor and adds the state of each row", async () => {
    const row = {
      id: ANA,
      kind: "institution_announcement",
      targetId: ANNOUNCEMENT,
      title: "Upisi",
      body: "Tekst.",
      createdAt: AT,
      readAt: null,
    };
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [row], rowCount: 1 })
      .mockResolvedValueOnce({
        rows: [{ id: ANA, archivedAt: AT, snoozedUntil: null }],
        rowCount: 1,
      });
    expect(await over(query).listInstitutionAnnouncements("t", DORA)).toEqual([
      {
        ...row,
        createdAt: "2026-12-13T09:30:00.000Z",
        readAt: null,
        archivedAt: "2026-12-13T09:30:00.000Z",
        snoozedUntil: null,
      },
    ]);
    expect(String(query.mock.calls[0]?.[0])).toContain(
      "institution.list_institution_announcement_notifications($1)",
    );
    expect(query.mock.calls[0]?.[1]).toEqual([DORA]);
  });
});

describe("postInstitutionAnnouncement with a request key (ARH-S9b)", () => {
  it("asks the function with the key", async () => {
    const query = posted([good]);
    await over(query).postInstitutionAnnouncement("t", { ...DRAFT, requestKey: KEY });
    expect(String(query.mock.calls[0]?.[0])).toContain(
      "institution.post_institution_announcement_with_key($6::uuid, $1, $2, $3::uuid, $4, $5)",
    );
    expect(query.mock.calls[0]?.[1]).toEqual(["students", null, null, "Upisi", "Tekst.", KEY]);
  });

  it("a repeated request has its count and nobody to tell; only with a key", async () => {
    const replay = [{ ...good, recipientIds: [] }];
    expect(
      await over(posted(replay)).postInstitutionAnnouncement("t", { ...DRAFT, requestKey: KEY }),
    ).toMatchObject({
      status: "sent",
      recipientCount: 2,
      recipientIds: [],
      repeated: { emailSentCount: null },
    });
    await expect(over(posted(replay)).postInstitutionAnnouncement("t", DRAFT)).rejects.toThrow(
      "unexpected institution announcement result",
    );
  });

  it("a repeat has the number the first call recorded; a new announcement has none", async () => {
    const ask = (row: object) =>
      over(posted([{ ...good, ...row }])).postInstitutionAnnouncement("t", {
        ...DRAFT,
        requestKey: KEY,
      });
    expect(await ask({ recipientIds: [], emailSentCount: 1 })).toMatchObject({
      repeated: { emailSentCount: 1 },
    });
    expect(await ask({ emailSentCount: null })).not.toHaveProperty("repeated");
    for (const row of [
      { recipientIds: [], emailSentCount: 3 },
      { recipientIds: [], emailSentCount: -1 },
      { recipientIds: [], emailSentCount: "1" },
      { emailSentCount: 1 },
    ])
      await expect(ask(row)).rejects.toThrow("unexpected institution announcement result");
  });

  it("records the number sent under the key", async () => {
    const query = posted([]);
    await over(query).recordInstitutionAnnouncementEmails("t", KEY, 1);
    expect(query.mock.calls[0]).toEqual([
      "SELECT institution.record_institution_announcement_emails($1::uuid, $2)",
      [KEY, 1],
    ]);
  });

  it("a key still allows no part of the accounts", async () => {
    await expect(
      over(posted([{ ...good, recipientIds: [ANA] }])).postInstitutionAnnouncement("t", {
        ...DRAFT,
        requestKey: KEY,
      }),
    ).rejects.toThrow("unexpected institution announcement result");
  });
});
