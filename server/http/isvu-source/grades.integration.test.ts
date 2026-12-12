// NF-N-ISVU-OCJ-SRV: the confirmation of a grade export when the database
// fails to commit AFTER the trial source received the batch. The preview is
// kept until a confirmation commits, so the retry with the same request key
// records it; the batch, already delivered, is not sent a second time. A fake
// IsvuGradeExports stands for the database; the source is a counting port. All
// values are invented. Two confirmations that overlap, the first rolling back
// after its batch was received, send it once: the second reads the delivery
// state again after it holds the export's lock.
import { afterEach, describe, expect, it } from "vitest";

import type { IsvuGradeExports } from "../../database/index.ts";
import type { IsvuPort } from "../../external/isvu/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createGradePreviews, createIsvuGradeRoutes } from "./grades.ts";

const ORIGIN = "https://ductura.example.invalid";
const COURSE = "7e1a2b3c-4d5e-4f60-8a71-b2c3d4e5f6a1";
const EXPORT = "5d1c2b3a-4f5e-4a6b-9c7d-8e9f0a1b2ca1";
const STUDENT = "3a5b7c9d-1e2f-4a3b-8c4d-5e6f7a8b9ca1";
const KEY = "9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7ea1";
const IDENTIFIER = "demo-student-3@demo.ductus.test";
const TOKEN = "izmisljeni-token-nastavnika-000000000000001";

let server: Running | undefined;
const previews = createGradePreviews();
afterEach(async () => {
  await server?.close();
  server = undefined;
});

describe("teacher.isvu-grades-confirm.post when the commit fails after sending", () => {
  it("keeps the preview, and the retry records the confirmation without sending again", async () => {
    let sends = 0;
    let commitFails = true;
    let confirmedAt: string | null = null;
    const port: IsvuPort = {
      mode: "mock",
      listCourses: async () => [],
      listEnrolled: async () => [
        { identifier: IDENTIFIER, givenName: "Lana", familyName: "Brezik" },
      ],
      submitGrades: async (_key, batch) => {
        sends += 1;
        return { ok: true, sent: batch.length, mode: "mock" };
      },
    };
    const exports: IsvuGradeExports = {
      async preview(_token, _input, within) {
        const value = await within({
          institutionSlug: "demo-fakultet",
          exportId: EXPORT,
          expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
          students: [{ studentId: STUDENT, identifier: IDENTIFIER }],
        });
        return { status: "done", value };
      },
      async confirm(_token, input, within) {
        if (confirmedAt !== null) {
          const value = await within({
            institutionSlug: "demo-fakultet",
            outcome: "replayed",
            sentCount: 1,
            confirmedAt,
          });
          return { status: "done", value };
        }
        if (input.sent === null) {
          return {
            status: "done",
            value: await within({ institutionSlug: "demo-fakultet", outcome: "expired" }),
          };
        }
        const at = new Date().toISOString();
        const value = await within({
          institutionSlug: "demo-fakultet",
          outcome: "confirmed",
          sentCount: input.sent,
          confirmedAt: at,
        });
        // The transaction's COMMIT, after `within` sent the batch.
        if (commitFails) throw new Error("commit failed");
        confirmedAt = at;
        return { status: "done", value };
      },
    };
    server = await startServer({
      host: "127.0.0.1",
      port: 0,
      layers: createLayers({ expectedOrigin: ORIGIN }),
      databases: createDatabases(),
      routes: createIsvuGradeRoutes({
        exports,
        portFor: () => port,
        previews,
        recordActivity: async () => undefined,
      }),
    });
    const post = async (path: string, body: unknown) => {
      const got = await fetch(`http://127.0.0.1:${server!.port}${path}`, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
          cookie: `__Host-ductus_session=${TOKEN}`,
        },
        body: JSON.stringify(body),
      });
      return { status: got.status, body: (await got.json()) as Record<string, unknown> };
    };

    const preview = await post(`/api/v1/teacher/courses/${COURSE}/isvu-grades/preview`, {
      sourceCourseKey: "SYN-101",
      grades: [{ studentId: STUDENT, grade: 4 }],
    });
    expect(preview.status).toBe(200);
    const confirmPath = `/api/v1/teacher/courses/${COURSE}/isvu-grades/${EXPORT}/confirm`;

    const failed = await post(confirmPath, { requestKey: KEY });
    expect(failed.status).toBe(503);
    expect(sends).toBe(1);

    commitFails = false;
    const retried = await post(confirmPath, { requestKey: KEY });
    expect(retried.status).toBe(200);
    expect(retried.body).toMatchObject({ sent: 1, replayed: false });
    expect(sends).toBe(1);
    expect(previews.take(EXPORT, COURSE)).toBeUndefined();

    const again = await post(confirmPath, { requestKey: KEY });
    expect(again.body).toMatchObject({ sent: 1, replayed: true });
    expect(sends).toBe(1);
  });
});

describe("teacher.isvu-grades-confirm.post when two confirmations overlap", () => {
  it("sends the batch once when the first rolls back after sending and the second waited for the lock", async () => {
    const overlapPreviews = createGradePreviews();
    let sends = 0;
    let commitFails = true;
    let confirmedAt: string | null = null;
    let arrived = 0;
    let secondArrived: () => void = () => undefined;
    const bothArrived = new Promise<void>((resolve) => {
      secondArrived = resolve;
    });
    // The export row's FOR UPDATE lock: one confirmation from `within` to its
    // COMMIT or rollback, the other waits for it.
    let lock: Promise<unknown> = Promise.resolve();
    const port: IsvuPort = {
      mode: "mock",
      listCourses: async () => [],
      listEnrolled: async () => [
        { identifier: IDENTIFIER, givenName: "Lana", familyName: "Brezik" },
      ],
      submitGrades: async (_key, batch) => {
        sends += 1;
        return { ok: true, sent: batch.length, mode: "mock" };
      },
    };
    const exports: IsvuGradeExports = {
      async preview(_token, _input, within) {
        const value = await within({
          institutionSlug: "demo-fakultet",
          exportId: EXPORT,
          expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
          students: [{ studentId: STUDENT, identifier: IDENTIFIER }],
        });
        return { status: "done", value };
      },
      async confirm(_token, input, within) {
        arrived += 1;
        // Both handlers read the preview before either holds the lock.
        if (arrived === 2) secondArrived();
        else await bothArrived;
        const run = lock.then(async () => {
          if (confirmedAt !== null) {
            return within({
              institutionSlug: "demo-fakultet",
              outcome: "already_confirmed",
              sentCount: 1,
              confirmedAt,
            });
          }
          const at = new Date().toISOString();
          const value = await within({
            institutionSlug: "demo-fakultet",
            outcome: "confirmed",
            sentCount: input.sent ?? 0,
            confirmedAt: at,
          });
          if (commitFails) {
            commitFails = false;
            throw new Error("commit failed");
          }
          confirmedAt = at;
          return value;
        });
        lock = run.catch(() => undefined);
        return { status: "done", value: await run };
      },
    };
    server = await startServer({
      host: "127.0.0.1",
      port: 0,
      layers: createLayers({ expectedOrigin: ORIGIN }),
      databases: createDatabases(),
      routes: createIsvuGradeRoutes({
        exports,
        portFor: () => port,
        previews: overlapPreviews,
        recordActivity: async () => undefined,
      }),
    });
    const post = async (path: string, body: unknown) => {
      const got = await fetch(`http://127.0.0.1:${server!.port}${path}`, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
          cookie: `__Host-ductus_session=${TOKEN}`,
        },
        body: JSON.stringify(body),
      });
      return { status: got.status, body: (await got.json()) as Record<string, unknown> };
    };

    const preview = await post(`/api/v1/teacher/courses/${COURSE}/isvu-grades/preview`, {
      sourceCourseKey: "SYN-101",
      grades: [{ studentId: STUDENT, grade: 4 }],
    });
    expect(preview.status).toBe(200);
    const confirmPath = `/api/v1/teacher/courses/${COURSE}/isvu-grades/${EXPORT}/confirm`;

    // Whichever holds the lock first fails to commit; the other one records.
    const answers = await Promise.all([
      post(confirmPath, { requestKey: KEY }),
      post(confirmPath, { requestKey: "0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3da2" }),
    ]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 503]);
    expect(answers.find((a) => a.status === 200)?.body).toMatchObject({
      sent: 1,
      replayed: false,
    });
    expect(sends).toBe(1);
    expect(overlapPreviews.take(EXPORT, COURSE)).toBeUndefined();
    overlapPreviews.close();
  });
});
