// The five channels of mentoring over HTTP on PostgreSQL (STUDIO-13-SRV): the
// routes, the port and the RPCs of 20261224850000 together. A teacher plans a
// preparation and the student reflects; two teachers of a work propose, return
// and agree while the student is refused; a teacher writes private and shared
// reading notes and the student reads the shared ones only; a teacher agrees a
// task and the student marks it done; a teacher publishes a guide for a group
// and two students mark their steps apart, never seen by the teacher. A person
// who is not of the work or the assignment gets the same 404 on every route. The
// rules themselves (and the bounds, retention and a teacher no longer of the
// work) are pgTAP's, db/main/tests/403-studio-mentoring.sql. All values are
// invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createStudioMentoringRoutesFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const institutionFixture = () =>
  readFileSync(new URL("institution.inc", FIXTURES), "utf8").replace(
    /^CREATE EXTENSION IF NOT EXISTS pgtap;\r?\n/mu,
    "",
  );

const ORIGIN = "https://ductura.example.invalid";
const WORK = "doc-a";
const ASSIGNMENT = "00000000-0000-4000-8000-0000000000a1"; // Z1 of K1
// One letter per person of the shared fixture, in the order of their ids.
const TEACHER = "A".repeat(43); // Vesna, teacher of K1
const OTHER_TEACHER = "B".repeat(43); // Marko, teacher of K1 from the day before
const ADMIN = "C".repeat(43); // Iva, administrator
const STUDENT = "D".repeat(43); // Ana, the student of doc-a
const OTHER_STUDENT = "E".repeat(43); // Dora, another student of K1
const OTHER_TENANT = "I".repeat(43); // Petra, another institution
const CLAIM = {
  nodeId: "0f0e0d0c-0b0a-4000-8000-000000000001",
  quote: "120 studenata",
  prefix: "uzorak od ",
  suffix: " iz",
  startHint: 10,
  endHint: 23,
};
const LATER = {
  nodeId: "0f0e0d0c-0b0a-4000-8000-000000000002",
  quote: "Tablica 2 prikazuje odgovore",
  prefix: "",
  suffix: " po",
  startHint: 0,
  endHint: 28,
};

type Json = Record<string, unknown>;

it("runs the channels of mentoring between teachers and students, over HTTP on PostgreSQL", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(institutionFixture());
    await db.exec(
      readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
        /^\\ir institution\.inc\r?\n/mu,
        "",
      ),
    );
    await db.exec(`
      INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from)
      VALUES ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-00000000000a',
              '00000000-0000-4000-8000-000000000102', 'teacher', now() - interval '1 day')`);
    const withActor: WithActor = (token, run) =>
      exclusive(db, async () => {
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
      });
    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: createStudioMentoringRoutesFor({ withActor }),
    });
    try {
      const base = `http://127.0.0.1:${server.port}/api/v1`;
      const cookie = (token: string) => `__Host-ductus_session=${token}`;
      const get = async (token: string, path: string) => {
        const answer = await fetch(base + path, { headers: { cookie: cookie(token) } });
        return { status: answer.status, json: (await answer.json()) as Json };
      };
      const post = async (token: string, path: string, body: unknown) => {
        const answer = await fetch(base + path, {
          method: "POST",
          headers: {
            cookie: cookie(token),
            origin: ORIGIN,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        });
        return { status: answer.status, json: (await answer.json()) as Json };
      };
      const work = (side: string, what: string) => `/${side}works/${WORK}/${what}`;
      const strangers = [OTHER_STUDENT, ADMIN, OTHER_TENANT];

      // 20. Preparation for a review.
      const prep = (token: string) => get(token, work("", "prep"));
      expect((await prep(STUDENT)).json).toEqual({ revision: 0, rounds: [] });
      const plan = {
        action: "plan",
        round: 1,
        after: 0,
        items: ["Ponoviti metodu", "Odgovor o uzorku"],
      };
      expect((await post(STUDENT, work("student/", "prep"), plan)).status).toBe(422);
      expect((await post(STUDENT, work("teacher/", "prep"), plan)).status).toBe(404);
      for (const token of strangers)
        expect((await post(token, work("teacher/", "prep"), plan)).status).toBe(404);
      for (const token of strangers) expect((await prep(token)).status).toBe(404);
      expect((await post(TEACHER, work("teacher/", "prep"), plan)).json).toEqual({
        round: 1,
        step: 1,
        revision: 1,
      });
      expect((await post(OTHER_TEACHER, work("teacher/", "prep"), plan)).status).toBe(409);
      const reflect = { round: 1, after: 1, reflection: "Ponovila sam metodu." };
      expect((await post(TEACHER, work("student/", "prep"), reflect)).status).toBe(404);
      expect((await post(STUDENT, work("student/", "prep"), reflect)).json).toEqual({
        round: 1,
        step: 2,
        revision: 2,
      });
      expect((await post(STUDENT, work("student/", "prep"), reflect)).status).toBe(409);
      const confirm = { action: "confirm", round: 1, after: 2, text: "Spremna si." };
      expect((await post(OTHER_TEACHER, work("teacher/", "prep"), confirm)).status).toBe(201);
      const prepRead = (await prep(STUDENT)).json as {
        rounds: { state: string; steps: { kind: string; own: boolean }[] }[];
      };
      expect(
        prepRead.rounds.map((r) => [
          r.state,
          r.steps.map((s) => `${s.kind}${s.own ? ":own" : ""}`),
        ]),
      ).toEqual([["confirmed", ["plan", "reflect:own", "confirm"]]]);

      // 25. Two mentors: the student has no access at all.
      const two = (token: string) => get(token, work("teacher/", "two-mentors"));
      for (const token of [STUDENT, ...strangers]) expect((await two(token)).status).toBe(404);
      const propose = {
        action: "propose",
        proposal: 1,
        after: 0,
        text: "Opisati uzorak pobliže.",
        anchor: CLAIM,
      };
      expect((await post(STUDENT, work("teacher/", "two-mentors"), propose)).status).toBe(404);
      expect((await post(TEACHER, work("teacher/", "two-mentors"), propose)).json).toEqual({
        proposal: 1,
        step: 1,
        revision: 1,
      });
      expect(
        (
          await post(TEACHER, work("teacher/", "two-mentors"), {
            action: "agree",
            proposal: 1,
            after: 1,
            text: null,
          })
        ).status,
      ).toBe(409);
      expect(
        (
          await post(OTHER_TEACHER, work("teacher/", "two-mentors"), {
            action: "return",
            proposal: 1,
            after: 1,
            text: "Dorada.",
          })
        ).status,
      ).toBe(201);
      expect(
        (
          await post(TEACHER, work("teacher/", "two-mentors"), {
            action: "revise",
            proposal: 1,
            after: 2,
            text: "Dorađeno.",
            anchor: null,
          })
        ).status,
      ).toBe(201);
      expect(
        (
          await post(OTHER_TEACHER, work("teacher/", "two-mentors"), {
            action: "agree",
            proposal: 1,
            after: 3,
            text: null,
          })
        ).status,
      ).toBe(201);
      const twoRead = (token: string) =>
        two(token).then(
          (a) =>
            (
              a.json as {
                proposals: {
                  state: string;
                  steps: { kind: string; own: boolean; mentor: number }[];
                }[];
              }
            ).proposals,
        );
      const asSeenBy = (proposals: Awaited<ReturnType<typeof twoRead>>) =>
        proposals.map((p) => [
          p.state,
          p.steps.map((s) => `${s.kind}:m${s.mentor}${s.own ? ":own" : ""}`),
        ]);
      expect(asSeenBy(await twoRead(TEACHER))).toEqual([
        ["agreed", ["propose:m1:own", "return:m2", "revise:m1:own", "agree:m2"]],
      ]);
      expect(asSeenBy(await twoRead(OTHER_TEACHER))).toEqual([
        ["agreed", ["propose:m1", "return:m2:own", "revise:m1", "agree:m2:own"]],
      ]);

      // 40. Reading notes: private for the author alone.
      const notes = (token: string) =>
        get(token, work("", "reading-notes")).then(
          (a) =>
            (a.json as { notes: { id: string; text: string; own: boolean; visibility: string }[] })
              .notes,
        );
      const noteRoute = work("teacher/", "reading-notes");
      const added = await post(TEACHER, noteRoute, {
        action: "add",
        aspect: "methodology",
        visibility: "private",
        text: "Privatna.",
        anchor: CLAIM,
      });
      expect(added.status).toBe(201);
      const privateId = added.json.id as string;
      expect(
        (
          await post(OTHER_TEACHER, noteRoute, {
            action: "add",
            aspect: "literature",
            visibility: "shared",
            text: "Zajednička.",
            anchor: LATER,
          })
        ).status,
      ).toBe(201);
      expect((await notes(STUDENT)).map((n) => n.text)).toEqual(["Zajednička."]);
      expect((await notes(TEACHER)).map((n) => [n.text, n.own])).toEqual([
        ["Privatna.", true],
        ["Zajednička.", false],
      ]);
      expect((await notes(OTHER_TEACHER)).map((n) => n.text)).toEqual(["Zajednička."]);
      expect(
        (
          await post(OTHER_TEACHER, noteRoute, {
            action: "visibility",
            id: privateId,
            visibility: "shared",
          })
        ).status,
      ).toBe(404);
      expect(
        (await post(OTHER_TEACHER, noteRoute, { action: "withdraw", id: privateId })).status,
      ).toBe(404);
      expect((await post(STUDENT, noteRoute, { action: "withdraw", id: privateId })).status).toBe(
        404,
      );
      expect(
        (
          await post(TEACHER, noteRoute, {
            action: "visibility",
            id: privateId,
            visibility: "shared",
          })
        ).json,
      ).toEqual({ id: privateId });
      expect((await notes(STUDENT)).map((n) => n.text)).toEqual(["Privatna.", "Zajednička."]);
      expect((await post(TEACHER, noteRoute, { action: "withdraw", id: privateId })).status).toBe(
        201,
      );
      expect((await notes(STUDENT)).map((n) => n.text)).toEqual(["Zajednička."]);
      for (const token of strangers)
        expect((await get(token, work("", "reading-notes"))).status).toBe(404);

      // 42. Agreements.
      const agreements = (token: string) =>
        get(token, work("", "agreements")).then(
          (a) =>
            (
              a.json as {
                agreements: { id: string; state: string; revision: number; after: unknown }[];
              }
            ).agreements,
        );
      const created = await post(TEACHER, work("teacher/", "agreements"), {
        action: "create",
        text: "Opisati uzorak.",
        before: CLAIM,
        after: null,
      });
      expect(created.status).toBe(201);
      const agreementId = created.json.id as string;
      expect(created.json.revision).toBe(1);
      expect(
        (
          await post(STUDENT, work("teacher/", "agreements"), {
            action: "update",
            id: agreementId,
            revision: 1,
            state: "dropped",
          })
        ).status,
      ).toBe(404);
      expect((await agreements(STUDENT)).map((a) => [a.state, a.revision, a.after])).toEqual([
        ["open", 1, null],
      ]);
      const done = { id: agreementId, revision: 1 };
      for (const token of [TEACHER, ...strangers])
        expect((await post(token, work("student/", "agreements"), done)).status).toBe(404);
      expect((await post(STUDENT, work("student/", "agreements"), done)).json).toEqual({
        id: agreementId,
        revision: 2,
      });
      expect((await post(STUDENT, work("student/", "agreements"), done)).status).toBe(409);
      expect(
        (
          await post(OTHER_TEACHER, work("teacher/", "agreements"), {
            action: "update",
            id: agreementId,
            revision: 1,
            state: "open",
          })
        ).status,
      ).toBe(409);
      expect(
        (
          await post(OTHER_TEACHER, work("teacher/", "agreements"), {
            action: "update",
            id: agreementId,
            revision: 2,
            after: LATER,
          })
        ).json,
      ).toEqual({ id: agreementId, revision: 3 });
      expect(
        (await agreements(TEACHER)).map((a) => [a.state, a.revision, a.after !== null]),
      ).toEqual([["done", 3, true]]);
      for (const token of strangers)
        expect((await get(token, work("", "agreements"))).status).toBe(404);

      // 39. The guide for a group of an assignment.
      const guidesPath = (side: string) => `/${side}/assignments/${ASSIGNMENT}/group-guides`;
      const guide = {
        action: "publish",
        title: "Upute za zajednički rad",
        group: "Skupina Sjever",
        intro: "Uvod.",
        steps: ["Prvi", "Drugi"],
      };
      for (const token of [STUDENT, OTHER_STUDENT, ADMIN, OTHER_TENANT]) {
        expect((await post(token, guidesPath("teacher"), guide)).status).toBe(404);
        expect((await get(token, guidesPath("teacher"))).status).toBe(404);
      }
      expect(
        (await post(TEACHER, guidesPath("teacher"), { ...guide, group: "ana@fak-a.example" }))
          .status,
      ).toBe(422);
      const published = await post(OTHER_TEACHER, guidesPath("teacher"), guide);
      expect(published.status).toBe(201);
      const guideId = published.json.id as string;
      const stepPath = `${guidesPath("student")}/${guideId}/steps`;
      for (const token of [TEACHER, ADMIN, OTHER_TENANT]) {
        expect((await get(token, guidesPath("student"))).status).toBe(404);
        expect((await post(token, stepPath, { step: 1, done: true })).status).toBe(404);
      }
      expect((await post(STUDENT, stepPath, { step: 1, done: true })).json).toEqual({ done: [1] });
      expect((await post(STUDENT, stepPath, { step: 3, done: true })).status).toBe(422);
      expect((await post(OTHER_STUDENT, stepPath, { step: 2, done: true })).json).toEqual({
        done: [2],
      });
      const studentGuides = (token: string) =>
        get(token, guidesPath("student")).then((a) =>
          (a.json as { guides: { done: number[] }[] }).guides.map((g) => g.done),
        );
      expect(await studentGuides(STUDENT)).toEqual([[1]]);
      expect(await studentGuides(OTHER_STUDENT)).toEqual([[2]]);
      const teacherView = await get(TEACHER, guidesPath("teacher"));
      expect(JSON.stringify(teacherView.json)).not.toContain("done");
      expect(
        (teacherView.json as { guides: { withdrawn: boolean }[] }).guides.map((g) => g.withdrawn),
      ).toEqual([false]);
      expect(
        (await post(STUDENT, guidesPath("teacher"), { action: "withdraw", id: guideId })).status,
      ).toBe(404);
      expect(
        (await post(TEACHER, guidesPath("teacher"), { action: "withdraw", id: guideId })).status,
      ).toBe(201);
      expect(
        (await post(TEACHER, guidesPath("teacher"), { action: "withdraw", id: guideId })).status,
      ).toBe(409);
      expect(await studentGuides(STUDENT)).toEqual([]);
      expect((await post(STUDENT, stepPath, { step: 1, done: false })).status).toBe(404);
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
});
