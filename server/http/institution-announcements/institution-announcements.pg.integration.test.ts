// NF-A-OBAVIJEST-SRV (Ductus#2071): an administrator's announcement over the live database roles
// (ductus_app with the caller's session token), through the real HTTP pipeline, with the fake mail
// transport. Proves what the fake post of index.integration.test.ts cannot: only the institution's
// administrator posts, another institution's course is 404, the audience comes from membership
// (never the author), each account told reads it on its own list (not on the generic inbox), the
// e-mail goes only to an address the address book gives, and the sixth in a day is 422. Fixture
// tokens of institution.inc: A Vesna and B Marko (teachers of fak-a), C Iva (administrator of
// fak-a), D Ana and E Dora (students of K1), F Boris (in no course), H Lea (administrator of fak-b),
// J Tomo (student of K3 in fak-b). Every person, address and text is invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createFakeEmailTransport } from "../../../test-support/fake-email/index.ts";
import { createTestDatabase } from "../../../test-support/database/index.ts";
import { createNotifications, type WithActor } from "../../database/index.ts";
import { createEmailService } from "../../external/email/index.ts";
import {
  createDatabases,
  createLayers,
  createNotificationsRoutesFor,
  startServer,
} from "../index.ts";

import { createInstitutionAnnouncementRoutes } from "./index.ts";

type Body = {
  code?: string;
  recipientCount?: number;
  emailSentCount?: number;
  notifications?: { kind: string; title?: string; body?: string; id: string }[];
};

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const TOKEN = {
  vesna: "A",
  marko: "B",
  iva: "C",
  ana: "D",
  dora: "E",
  boris: "F",
  lea: "H",
  tomo: "J",
} as const;
const ID = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`;
const ANA = ID(4);
const K1 = "00000000-0000-4000-8000-0000000000c1";
const K3 = "00000000-0000-4000-8000-0000000000c3";

it("tells the audience of the institution's administrator, once each, and refuses everyone else", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));

    // One connection: calls run one at a time.
    let queue: Promise<unknown> = Promise.resolve();
    const withOneActor: WithActor = async (token, run) => {
      await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
      await db.exec("SET LOCAL ROLE ductus_app");
      try {
        return await run({
          async query<Row>(sql: string, args?: readonly unknown[]) {
            const { rows } = await db.query<Row>(sql, [...(args ?? [])]);
            return { rows, rowCount: rows.length };
          },
        });
      } finally {
        await db.exec("RESET ROLE");
      }
    };
    const withActor: WithActor = (token, run) => {
      const next = queue.then(() => withOneActor(token, run));
      queue = next.catch(() => undefined);
      return next;
    };
    const transport = createFakeEmailTransport();
    const notifications = createNotifications(withActor);
    server = await startServer({
      host: "127.0.0.1",
      port: 0,
      layers: createLayers({ expectedOrigin: ORIGIN }),
      databases: createDatabases(),
      routes: [
        ...createInstitutionAnnouncementRoutes({
          post: (token, draft) => notifications.postInstitutionAnnouncement(token, draft),
          recordEmails: (token, requestKey, sent) =>
            notifications.recordInstitutionAnnouncementEmails(token, requestKey, sent),
          email: createEmailService(transport),
          // Only Ana has an address in this invented book.
          addressBook: async (ids) => (ids.includes(ANA) ? ["ana@fak-a.example.invalid"] : []),
          recordActivity: async () => undefined,
        }),
        ...createNotificationsRoutesFor({ withActor }),
      ],
    });
    const base = `http://127.0.0.1:${server.port}/api/v1`;
    const call = async (
      method: "GET" | "POST",
      who: keyof typeof TOKEN | null,
      path: string,
      body?: unknown,
    ) => {
      const answer = await fetch(base + path, {
        method,
        headers: {
          ...(who === null ? {} : { cookie: `__Host-ductus_session=${TOKEN[who].repeat(43)}` }),
          ...(method === "POST"
            ? {
                origin: ORIGIN,
                "sec-fetch-site": "same-origin",
                "content-type": "application/json",
              }
            : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: answer.status, body: (await answer.json()) as Body };
    };
    const post = (who: keyof typeof TOKEN | null, body: unknown) =>
      call("POST", who, "/institution/admin/announcements", body);
    const inbox = async (who: keyof typeof TOKEN) =>
      (await call("GET", who, "/notifications/institution-announcements")).body.notifications?.map(
        (n) => n.title,
      );
    const text = (title: string) => ({ title, body: `${title}: izmišljeni tekst.` });

    // Who may not: no session, a teacher, a student; another institution's course.
    expect((await post(null, { audience: "students", ...text("Nitko") })).status).toBe(401);
    expect((await post("vesna", { audience: "students", ...text("Nastavnica") })).status).toBe(403);
    expect((await post("ana", { audience: "teachers", ...text("Studentica") })).status).toBe(403);
    expect((await post("lea", { audience: "course", courseId: K1, ...text("Tuđi") })).status).toBe(
      404,
    );
    expect((await post("iva", { audience: "course", courseId: K3, ...text("Tuđi") })).status).toBe(
      404,
    );
    // Invalid: a year nobody is in, a title with a line break.
    expect(
      (await post("iva", { audience: "study_year", studyYear: 3, ...text("Prazno") })).status,
    ).toBe(422);
    expect(
      (await post("iva", { audience: "teachers", title: "A\nB", body: "Tekst." })).status,
    ).toBe(422);
    expect(transport.outbox()).toEqual([]);

    // The audiences, from membership: Iva is never told.
    const keyed = {
      audience: "students",
      ...text("Studentima"),
      requestKey: "00000000-0000-4000-8000-0000000090b1",
    };
    const students = await post("iva", keyed);
    expect(students).toEqual({
      status: 200,
      body: expect.objectContaining({ recipientCount: 2, emailSentCount: 1 }),
    });
    expect(transport.outbox()).toEqual([
      {
        from: "noreply@ductura.org",
        to: "ana@fak-a.example.invalid",
        subject: "Studentima",
        text: "Studentima: izmišljeni tekst.",
      },
    ]);
    // ARH-S9b: the repeat answers the same, the e-mails of the first one too, and sends none.
    expect(await post("iva", keyed)).toEqual(students);
    expect(transport.outbox()).toHaveLength(1);
    expect((await post("iva", { audience: "teachers", ...text("Nastavnicima") })).body).toEqual(
      expect.objectContaining({ recipientCount: 2, emailSentCount: 0 }),
    );
    expect(
      (await post("iva", { audience: "course", courseId: K1.toUpperCase(), ...text("K1") })).body,
    ).toEqual(expect.objectContaining({ recipientCount: 2 }));

    // Each reads its own, with title and text; nobody else does; the generic inbox leaves them out.
    expect(await inbox("ana")).toEqual(expect.arrayContaining(["Studentima", "K1"]));
    expect(await inbox("ana")).toHaveLength(2);
    expect(await inbox("vesna")).toEqual(["Nastavnicima"]);
    expect(await inbox("boris")).toEqual([]);
    expect(await inbox("iva")).toEqual([]);
    expect(await inbox("tomo")).toEqual([]);
    expect(await inbox("lea")).toEqual([]);
    expect(
      (await call("GET", "ana", "/notifications")).body.notifications?.map((n) => n.kind),
    ).not.toContain("institution_announcement");
    const own = (await call("GET", "ana", "/notifications/institution-announcements")).body
      .notifications![0]!;
    expect(
      (await call("GET", "dora", `/notifications/institution-announcements?before=${own.id}`))
        .status,
    ).toBe(404);

    // The bound: 5 a day for fak-a; fak-b has its own.
    expect((await post("iva", { audience: "students", ...text("Četvrta") })).status).toBe(200);
    expect((await post("iva", { audience: "students", ...text("Peta") })).status).toBe(200);
    expect((await post("iva", { audience: "students", ...text("Šesta") })).status).toBe(422);
    expect((await post("lea", { audience: "students", ...text("Fakultet B") })).body).toEqual(
      expect.objectContaining({ recipientCount: 1 }),
    );
    expect(await inbox("tomo")).toEqual(["Fakultet B"]);
  } finally {
    await server?.close();
    await db.close();
  }
});
