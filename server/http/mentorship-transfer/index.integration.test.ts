// NF-A-MENTOR-PRIJENOS-SRV (Ductus#2071): the three mentorship transfer routes on a real server
// with the real pipeline and a fake store. Who may and what moves is proven against PostgreSQL in
// mentorship-transfer.pg.integration.test.ts and db/main/tests/345-mentorship-transfer.sql. Every
// id and name below is invented.
import { afterEach, describe, expect, it, vi } from "vitest";

import type { MentorshipTransferStore } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createMentorshipTransferRoutes } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const COOKIE = `__Host-ductus_session=${"A".repeat(43)}`;
const FROM = "00000000-0000-4000-8000-0000000001ab";
const TO = "00000000-0000-4000-8000-0000000001cd";
const NOTE = "00000000-0000-4000-8000-0000000002ef";
const BEFORE = "00000000-0000-4000-8000-0000000003ef";
const TRANSFER_ID = "00000000-0000-4000-8000-0000000004aa";

const PREVIEW = {
  mentorships: [
    { mentorshipId: NOTE, workType: "master_thesis", startedAt: "2026-01-01T10:00:00.000Z" },
  ],
  committees: [{ documentId: "doc-1", role: "chair" as const }],
  courses: [
    { courseId: BEFORE, name: "Izmišljeni kolegij", academicYear: "2026/2027", holder: false },
  ],
};
const CHANGE = {
  id: NOTE,
  kind: "mentor_changed",
  targetId: BEFORE,
  workType: "master_thesis",
  mentorName: { givenName: "Vesna", familyName: "Izmišljanić" },
  createdAt: "2026-02-01T10:00:00.000Z",
  readAt: null,
  archivedAt: null,
  snoozedUntil: null,
};

const store = {
  preview: vi.fn(),
  transfer: vi.fn(),
  mentorChanges: vi.fn(),
};
const activity: string[] = [];
const zd = (code: string) => Object.assign(new Error(code), { code });

let server: Running | undefined;
async function start() {
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: createMentorshipTransferRoutes({
      store: store as unknown as MentorshipTransferStore,
      recordActivity: async (token) => activity.push(token),
      timeoutMs: 300,
    }),
  });
  return `http://127.0.0.1:${server.port}/api/v1`;
}
afterEach(async () => {
  for (const fn of Object.values(store)) fn.mockReset();
  activity.length = 0;
  await server?.close();
  server = undefined;
});

const read = (base: string, path: string, cookie: string | null = COOKIE) =>
  fetch(base + path, cookie === null ? {} : { headers: { cookie } });
const post = (
  base: string,
  id: string,
  body: string,
  extra: Record<string, string> = {},
  cookie: string | null = COOKIE,
) =>
  fetch(`${base}/institution/teachers/${id}/mentorship-transfer`, {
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
const previewPath = (id: string) => `/institution/teachers/${id}/mentorship-transfer`;

describe("mentorship.transfer-preview.get", () => {
  it("answers 200 with what the person holds, asking for the path id in lower case", async () => {
    store.preview.mockResolvedValue(PREVIEW);
    const base = await start();
    const got = await read(base, previewPath(FROM.toUpperCase()));
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual(PREVIEW);
    expect(store.preview).toHaveBeenCalledWith("A".repeat(43), FROM);
  });
  it("is 401 without a session and never asks the store", async () => {
    const base = await start();
    expect((await read(base, previewPath(FROM), null)).status).toBe(401);
    expect(store.preview).not.toHaveBeenCalled();
  });
  it("is 403 for a caller who is not an administrator", async () => {
    store.preview.mockRejectedValue(zd("ZD403"));
    const base = await start();
    expect((await read(base, previewPath(FROM))).status).toBe(403);
  });
  it("is 404 for a person who is not of the institution (null)", async () => {
    store.preview.mockResolvedValue(null);
    const base = await start();
    expect((await read(base, previewPath(FROM))).status).toBe(404);
  });
  it("is 422 for a malformed id without asking the store", async () => {
    const base = await start();
    for (const id of ["not-a-uuid", `${FROM}x`, "%E0%A4%A"]) {
      expect((await read(base, previewPath(id))).status).toBe(422);
    }
    expect(store.preview).not.toHaveBeenCalled();
  });
  it("is 503 on an unexpected error and on an answer outside the contract", async () => {
    store.preview.mockRejectedValueOnce(new Error("down"));
    const base = await start();
    expect((await read(base, previewPath(FROM))).status).toBe(503);
    store.preview.mockResolvedValueOnce({ ...PREVIEW, extra: 1 });
    expect((await read(base, previewPath(FROM))).status).toBe(503);
  });
});

describe("mentorship.transfer.post", () => {
  const OUTCOME = { transferId: TRANSFER_ID, mentorships: 2, committees: 1 };

  it("moves from the id in the path to the id in the body, in lower case", async () => {
    store.transfer.mockResolvedValue(OUTCOME);
    const base = await start();
    const got = await post(
      base,
      FROM.toUpperCase(),
      JSON.stringify({ toTeacherId: TO.toUpperCase() }),
    );
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual(OUTCOME);
    expect(store.transfer).toHaveBeenCalledTimes(1);
    expect(store.transfer).toHaveBeenCalledWith("A".repeat(43), FROM, TO);
  });
  it("counts activity only after an accepted transfer", async () => {
    store.transfer.mockResolvedValue({ transferId: null, mentorships: 0, committees: 0 });
    const base = await start();
    const got = await post(base, FROM, JSON.stringify({ toTeacherId: TO }));
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual({ transferId: null, mentorships: 0, committees: 0 });
    await vi.waitFor(() => expect(activity).toEqual(["A".repeat(43)]));
    for (const error of [zd("ZD403"), zd("ZD404"), new Error("down")]) {
      activity.length = 0;
      store.transfer.mockRejectedValueOnce(error);
      await post(base, FROM, JSON.stringify({ toTeacherId: TO }));
      await new Promise((r) => setTimeout(r, 30));
      expect(activity).toEqual([]);
    }
    await post(base, FROM, '{"toTeacherId":1}');
    expect(activity).toEqual([]);
  });
  it("is 401 without a session and 403 for a non-administrator", async () => {
    const base = await start();
    expect((await post(base, FROM, JSON.stringify({ toTeacherId: TO }), {}, null)).status).toBe(
      401,
    );
    expect(store.transfer).not.toHaveBeenCalled();
    store.transfer.mockRejectedValue(zd("ZD403"));
    expect((await post(base, FROM, JSON.stringify({ toTeacherId: TO }))).status).toBe(403);
  });
  it("is 404 when the database finds nobody to move", async () => {
    store.transfer.mockRejectedValue(zd("ZD404"));
    const base = await start();
    expect((await post(base, FROM, JSON.stringify({ toTeacherId: TO }))).status).toBe(404);
  });
  it("is 422 for the database's invalid input", async () => {
    store.transfer.mockRejectedValue(zd("ZD422"));
    const base = await start();
    expect((await post(base, FROM, JSON.stringify({ toTeacherId: TO }))).status).toBe(422);
  });
  it("is 422 for a malformed path id or a body that is not exactly {toTeacherId: uuid}", async () => {
    const base = await start();
    expect((await post(base, "nope", JSON.stringify({ toTeacherId: TO }))).status).toBe(422);
    for (const body of [
      "{}",
      "[]",
      "null",
      JSON.stringify({ toTeacherId: TO, extra: 1 }),
      JSON.stringify({ toTeacherId: 7 }),
      JSON.stringify({ toTeacherId: `${TO}x` }),
      JSON.stringify({ other: TO }),
      JSON.stringify({ teacherId: TO }),
    ]) {
      expect((await post(base, FROM, body)).status).toBe(422);
    }
    expect(store.transfer).not.toHaveBeenCalled();
  });
  it("is 415 for another media type and 400 for broken JSON", async () => {
    const base = await start();
    expect(
      (
        await post(base, FROM, JSON.stringify({ toTeacherId: TO }), {
          "content-type": "text/plain",
        })
      ).status,
    ).toBe(415);
    expect((await post(base, FROM, "{not json")).status).toBe(400);
    expect(store.transfer).not.toHaveBeenCalled();
  });
  it("is 503 on an unexpected error or an answer outside the contract", async () => {
    store.transfer.mockRejectedValueOnce(new Error("down"));
    const base = await start();
    expect((await post(base, FROM, JSON.stringify({ toTeacherId: TO }))).status).toBe(503);
    store.transfer.mockResolvedValueOnce({ transferId: "x", mentorships: 1, committees: 0 });
    expect((await post(base, FROM, JSON.stringify({ toTeacherId: TO }))).status).toBe(503);
  });
});

describe("mentorship.mentor-changes.list.get", () => {
  const PATH = "/notifications/mentor-changes";

  it("answers 200 with the page and no cursor when it is the last", async () => {
    store.mentorChanges.mockResolvedValue([CHANGE]);
    const base = await start();
    const got = await read(base, PATH);
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual({ notifications: [CHANGE], nextBefore: null });
    expect(store.mentorChanges).toHaveBeenCalledWith("A".repeat(43), null);
  });
  it("cuts a page at 50 and names the last of it as nextBefore", async () => {
    const rows = Array.from({ length: 51 }, (_, n) => ({
      ...CHANGE,
      id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    }));
    store.mentorChanges.mockResolvedValue(rows);
    const base = await start();
    const body = (await (await read(base, PATH)).json()) as {
      notifications: unknown[];
      nextBefore: string;
    };
    expect(body.notifications).toHaveLength(50);
    expect(body.nextBefore).toBe(rows[49]!.id);
  });
  it("passes the cursor in lower case", async () => {
    store.mentorChanges.mockResolvedValue([]);
    const base = await start();
    expect((await read(base, `${PATH}?before=${BEFORE.toUpperCase()}`)).status).toBe(200);
    expect(store.mentorChanges).toHaveBeenCalledWith("A".repeat(43), BEFORE);
  });
  it("is 401 without a session", async () => {
    const base = await start();
    expect((await read(base, PATH, null)).status).toBe(401);
  });
  it("reads a cursor that is not the caller's as 404", async () => {
    store.mentorChanges.mockRejectedValue(zd("ZD403"));
    const base = await start();
    expect((await read(base, `${PATH}?before=${BEFORE}`)).status).toBe(404);
  });
  it("is 422 for a malformed cursor or an unknown query key", async () => {
    const base = await start();
    for (const query of ["?before=x", "?before=", "?other=1", `?before=${BEFORE}&other=1`]) {
      expect((await read(base, PATH + query)).status).toBe(422);
    }
    expect(store.mentorChanges).not.toHaveBeenCalled();
  });
  it("is 503 on an unexpected error", async () => {
    store.mentorChanges.mockRejectedValue(new Error("down"));
    const base = await start();
    expect((await read(base, PATH)).status).toBe(503);
  });
});
