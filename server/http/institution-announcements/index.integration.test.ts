// NF-A-OBAVIJEST-SRV (Ductus#2071): notifications.institution-announcements.post on a real server
// with the real pipeline, a fake post and the fake mail transport. Who may, the audience and the
// bound are proven against PostgreSQL in institution-announcements.pg.integration.test.ts and
// db/main/tests/358-institution-announcement.sql. Every id, name and address below is invented.
import { afterEach, describe, expect, it, vi } from "vitest";

import { createFakeEmailTransport } from "../../../test-support/fake-email/index.ts";
import type { InstitutionAnnouncementPosted } from "../../database/index.ts";
import { type AddressBook, createEmailService } from "../../external/email/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createInstitutionAnnouncementRoutes } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const COOKIE = `__Host-ductus_session=${"A".repeat(43)}`;
const COURSE = "00000000-0000-4000-8000-0000000357C1";
const ANNOUNCEMENT = "00000000-0000-4000-8000-000003574101";
const KEY = "0F0F0F0F-0000-4000-8000-0000000000AB";
const ANA = "00000000-0000-4000-8000-000000000104";
const DORA = "00000000-0000-4000-8000-000000000105";
const AT = "2026-12-13T09:30:00.000Z";
const SENT: InstitutionAnnouncementPosted = {
  status: "sent",
  announcementId: ANNOUNCEMENT,
  recipientCount: 2,
  recipientIds: [ANA, DORA],
  createdAt: AT,
};
type Answer = { emailSentCount?: number; code?: string };
const STUDENTS = { audience: "students", title: "Upisi", body: "Upisi počinju.\nVidimo se." };

const postPort = vi.fn<(token: string, draft: unknown) => Promise<InstitutionAnnouncementPosted>>();
const recordPort = vi.fn<(token: string, requestKey: string, sent: number) => Promise<void>>();
const activity: string[] = [];
let server: Running | undefined;

async function start(
  options: {
    addressBook?: AddressBook | null;
    transport?: ReturnType<typeof createFakeEmailTransport> | null;
  } = {},
) {
  const transport = options.transport === undefined ? null : options.transport;
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: createInstitutionAnnouncementRoutes({
      post: postPort,
      recordEmails: recordPort,
      email: createEmailService(transport),
      addressBook: options.addressBook ?? null,
      recordActivity: async (token) => activity.push(token),
      timeoutMs: 300,
    }),
  });
  return `http://127.0.0.1:${server.port}/api/v1/institution/admin/announcements`;
}
afterEach(async () => {
  postPort.mockReset();
  recordPort.mockReset();
  activity.length = 0;
  await server?.close();
  server = undefined;
});

const send = (
  url: string,
  body: string,
  extra: Record<string, string> = {},
  cookie: string | null = COOKIE,
) =>
  fetch(url, {
    method: "POST",
    headers: {
      ...(cookie === null ? {} : { cookie }),
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      ...extra,
    },
    body,
  });

describe("notifications.institution-announcements.post", () => {
  it("200: the counts, the draft from named fields, the session touched once", async () => {
    postPort.mockResolvedValue(SENT);
    const url = await start();
    const response = await send(url, JSON.stringify(STUDENTS));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      announcementId: ANNOUNCEMENT,
      recipientCount: 2,
      emailSentCount: 0,
      createdAt: AT,
    });
    expect(postPort).toHaveBeenCalledWith("A".repeat(43), STUDENTS);
    expect(activity).toEqual(["A".repeat(43)]);
  });

  it("passes a year and a course (lowercased) and nothing else", async () => {
    postPort.mockResolvedValue(SENT);
    const url = await start();
    await send(
      url,
      JSON.stringify({ audience: "study_year", studyYear: 2, title: "G", body: "T" }),
    );
    await send(
      url,
      JSON.stringify({ audience: "course", courseId: COURSE, title: "K", body: "T" }),
    );
    expect(postPort.mock.calls.map((call) => call[1])).toEqual([
      { audience: "study_year", studyYear: 2, title: "G", body: "T" },
      { audience: "course", courseId: COURSE.toLowerCase(), title: "K", body: "T" },
    ]);
  });

  it("ARH-S9b: passes the request key lowercased; a malformed one is 422 before the port", async () => {
    postPort.mockResolvedValue(SENT);
    const url = await start();
    await send(url, JSON.stringify({ ...STUDENTS, requestKey: KEY }));
    expect(postPort).toHaveBeenCalledWith("A".repeat(43), {
      ...STUDENTS,
      requestKey: KEY.toLowerCase(),
    });
    postPort.mockClear();
    const bad = await send(url, JSON.stringify({ ...STUDENTS, requestKey: "nije-uuid" }));
    expect(bad.status).toBe(422);
    expect(postPort).not.toHaveBeenCalled();
  });

  it.each([
    ["the number of the first one", 1, { emailSentCount: 1 }],
    ["a known 0", 0, { emailSentCount: 0 }],
    [
      "that it is not known, never a silent 0",
      null,
      { emailSentCount: 0, emailCountUnknown: true },
    ],
  ])("ARH-S9b: a repeated request sends nothing and answers %s", async (_, known, answer) => {
    postPort.mockResolvedValue({ ...SENT, recipientIds: [], repeated: { emailSentCount: known } });
    const addressBook = vi.fn<AddressBook>();
    const url = await start({ transport: createFakeEmailTransport(), addressBook });
    const response = await send(url, JSON.stringify({ ...STUDENTS, requestKey: KEY }));
    expect(await response.json()).toEqual({
      announcementId: ANNOUNCEMENT,
      recipientCount: 2,
      createdAt: AT,
      ...answer,
    });
    expect(addressBook).not.toHaveBeenCalled();
    expect(recordPort).not.toHaveBeenCalled();
  });

  it("ARH-S9b: records the number sent under the key, 0 too, and only with a key", async () => {
    postPort.mockResolvedValue(SENT);
    let url = await start({
      transport: createFakeEmailTransport(),
      addressBook: async () => ["ana@fak-a.example.invalid"],
    });
    await send(url, JSON.stringify({ ...STUDENTS, requestKey: KEY }));
    expect(recordPort.mock.calls).toEqual([["A".repeat(43), KEY.toLowerCase(), 1]]);
    recordPort.mockClear();
    await send(url, JSON.stringify(STUDENTS));
    expect(recordPort).not.toHaveBeenCalled();
    await server?.close();
    url = await start();
    await send(url, JSON.stringify({ ...STUDENTS, requestKey: KEY }));
    expect(recordPort.mock.calls).toEqual([["A".repeat(43), KEY.toLowerCase(), 0]]);
  });

  it("ARH-S9b: a failed recording never changes the answer", async () => {
    postPort.mockResolvedValue(SENT);
    recordPort.mockRejectedValue(new Error("database down"));
    const url = await start({
      transport: createFakeEmailTransport(),
      addressBook: async () => ["ana@fak-a.example.invalid"],
    });
    const response = await send(url, JSON.stringify({ ...STUDENTS, requestKey: KEY }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ recipientCount: 2, emailSentCount: 1 });
  });

  it("e-mails each address the address book has, through the fake transport", async () => {
    postPort.mockResolvedValue(SENT);
    const transport = createFakeEmailTransport();
    const asked: (readonly string[])[] = [];
    const url = await start({
      transport,
      addressBook: async (ids) => {
        asked.push(ids);
        return ["ana@fak-a.example.invalid"];
      },
    });
    const response = await send(url, JSON.stringify(STUDENTS));
    expect(response.status).toBe(200);
    expect(((await response.json()) as Answer).emailSentCount).toBe(1);
    expect(asked).toEqual([[ANA, DORA]]);
    expect(transport.outbox()).toEqual([
      {
        from: "noreply@ductura.org",
        to: "ana@fak-a.example.invalid",
        subject: "Upisi",
        text: "Upisi počinju.\nVidimo se.",
      },
    ]);
  });

  it("e-mail off or a failing address book never changes the answer", async () => {
    postPort.mockResolvedValue(SENT);
    let url = await start({ addressBook: async () => ["ana@fak-a.example.invalid"] });
    let response = await send(url, JSON.stringify(STUDENTS));
    expect(response.status).toBe(200);
    expect(((await response.json()) as Answer).emailSentCount).toBe(0);
    await server?.close();
    url = await start({
      transport: createFakeEmailTransport(),
      addressBook: () => Promise.reject(new Error("address book down")),
    });
    response = await send(url, JSON.stringify(STUDENTS));
    expect(response.status).toBe(200);
    expect(((await response.json()) as Answer).emailSentCount).toBe(0);
  });

  it("401 without a session, before anything is read", async () => {
    const url = await start();
    const response = await send(url, JSON.stringify(STUDENTS), {}, null);
    expect(response.status).toBe(401);
    expect(postPort).not.toHaveBeenCalled();
  });

  it.each([
    ["forbidden", 403],
    ["not_found", 404],
    ["invalid_input", 422],
    ["unauthorized", 401],
  ] as const)("the database's %s is %i, and the session is not touched", async (status, code) => {
    postPort.mockResolvedValue({ status });
    const url = await start();
    const response = await send(url, JSON.stringify(STUDENTS));
    expect(response.status).toBe(code);
    expect(((await response.json()) as Answer).code).toBe(status);
    expect(activity).toEqual([]);
  });

  it.each([
    ["an unknown audience", { audience: "everyone", title: "T", body: "B" }],
    ["a year audience without a year", { audience: "study_year", title: "T", body: "B" }],
    ["year 9", { audience: "study_year", studyYear: 9, title: "T", body: "B" }],
    ["a year as text", { audience: "study_year", studyYear: "2", title: "T", body: "B" }],
    ["a course that is no UUID", { audience: "course", courseId: "k1", title: "T", body: "B" }],
    [
      "a course with another audience",
      { audience: "students", courseId: COURSE, title: "T", body: "B" },
    ],
    ["an attachment", { ...STUDENTS, attachments: ["x.pdf"] }],
    ["a list of addresses", { ...STUDENTS, emails: ["a@x.example.invalid"] }],
    ["an empty title", { ...STUDENTS, title: "" }],
    ["a title of 121 characters", { ...STUDENTS, title: "n".repeat(121) }],
    ["a text of 4001 characters", { ...STUDENTS, body: "t".repeat(4001) }],
    ["a NUL in the text", { ...STUDENTS, body: "a\u0000b" }],
    ["an array", [STUDENTS]],
  ])("422 for %s, nothing posted", async (_what, body) => {
    const url = await start();
    const response = await send(url, JSON.stringify(body));
    expect(response.status).toBe(422);
    expect(postPort).not.toHaveBeenCalled();
  });

  it("415 for another media type, 400 for broken JSON", async () => {
    const url = await start();
    expect(
      (await send(url, JSON.stringify(STUDENTS), { "content-type": "text/plain" })).status,
    ).toBe(415);
    expect((await send(url, "{")).status).toBe(400);
    expect(postPort).not.toHaveBeenCalled();
  });

  it("403 for a cross-site request (the pipeline's guard)", async () => {
    const url = await start();
    const response = await send(url, JSON.stringify(STUDENTS), { "sec-fetch-site": "cross-site" });
    expect(response.status).toBe(403);
    expect(postPort).not.toHaveBeenCalled();
  });

  it("503 when the database fails or answers outside the contract", async () => {
    postPort.mockRejectedValueOnce(new Error("database down"));
    postPort.mockResolvedValueOnce({ ...SENT, announcementId: "ne-uuid" });
    const url = await start();
    expect((await send(url, JSON.stringify(STUDENTS))).status).toBe(503);
    expect((await send(url, JSON.stringify(STUDENTS))).status).toBe(503);
  });
});
