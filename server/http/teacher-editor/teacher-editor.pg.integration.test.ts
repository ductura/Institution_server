import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import { createTeacherNotes, type WithActor } from "../../database/index.ts";
import { createCommentBankRoutes } from "../comments/index.ts";
import { createConsultationRecordRoutesFor } from "../consultation-records/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";
import { createMentorshipConsultationRoutesFor } from "../mentorship-consultations/index.ts";

import { createTeacherEditorRoutesFor } from "./index.ts";

// SRV-ED-1 (Ductus#2071) over the live database roles: comment-bank usage,
// revision plans with their steps, and the kind and deadline of agreed tasks.
// Tokens (fixtures/institution.inc): A Vesna (teacher of K1), B Marko (teacher
// of K2), D Ana (student of K1, owns doc-a), E Dora (another student of K1),
// I Petra (teacher at another institution), X an expired session. Every
// person, course and text is invented.
const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const DOCUMENT = "doc-a";
const NODE = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c31";

type Json = Record<string, unknown>;
type StepBody = { seq: number; kind: string; state: string; text: string | null };
type PlanBody = { id: string; items: { id: string; steps: StepBody[] }[] };

it("keeps comment usage, revision plans with their steps and task details along relations only", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    await db.exec(
      readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
        /^\\ir institution\.inc\r?\n/mu,
        "",
      ),
    );
    // A revision for the plan and the record to name; doc-b of the other
    // institution has a revision 2 that doc-a has not.
    await db.query(
      `INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
       SELECT document_id, institution_id, 1, 0, principal_id, content_hash
         FROM evidence.document_revision WHERE revision = 0 AND document_id = 'doc-b'`,
    );
    await db.query(
      `INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
       SELECT document_id, institution_id, 2, 1, principal_id, content_hash
         FROM evidence.document_revision WHERE revision = 1 AND document_id = 'doc-b'`,
    );

    const runFixture = async (sql: string) =>
      (await db.query<{ outcome: string }>(sql)).rows[0]!.outcome;
    expect(
      await runFixture(`SELECT pg_temp.call('ana','pkg-a','request-1',pg_temp.descriptor(),
              0,repeat('a',64),repeat('d',64),repeat('b',64)) AS outcome`),
    ).toBe("reserved");
    expect(
      await runFixture(
        `SELECT pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$) AS outcome`,
      ),
    ).toBe("requested");
    expect(
      await runFixture(`SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid,%L)',
           (SELECT id FROM evidence.submission_request WHERE document_id='doc-a'),pg_temp.h('d'))) AS outcome`),
    ).toBe("recorded");
    // One connection: calls, the routes' fire-and-forget activity write included, run one at a time.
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
    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: [
        ...createTeacherEditorRoutesFor({ withActor }),
        ...createCommentBankRoutes(createTeacherNotes(withActor)),
        ...createConsultationRecordRoutesFor({ withActor }),
        ...createMentorshipConsultationRoutesFor({ withActor }),
      ],
    });
    try {
      const call = async (
        actor: string,
        method: string,
        path: string,
        body?: unknown,
        sources = false,
      ) => {
        const response = await fetch(`http://127.0.0.1:${server.port}/api/v1/${path}`, {
          method,
          headers: {
            ...(sources ? { prefer: "include-plan-sources" } : {}),
            cookie: `__Host-ductus_session=${actor.repeat(43)}`,
            ...(method === "GET"
              ? {}
              : {
                  origin: ORIGIN,
                  "sec-fetch-site": "same-origin",
                  "content-type": "application/json",
                }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        return { status: response.status, body: (await response.json()) as Json };
      };

      // (a) "Moji komentari": only the author counts and reads the use of an own template.
      const first = await call("A", "POST", "teacher/comment-bank", {
        text: "Prvi izmišljeni komentar.",
        kind: "sugg",
      });
      const second = await call("A", "POST", "teacher/comment-bank", {
        text: "Drugi izmišljeni komentar.",
        kind: "must",
      });
      expect([first.status, second.status]).toEqual([201, 201]);
      const t1 = first.body.id as string;
      const t2 = second.body.id as string;
      const uses = (id: string) => `teacher/comment-bank/${id}/uses`;
      expect((await call("A", "GET", "teacher/comment-bank-usage")).body.entries).toEqual([
        { id: t1, useCount: 0, lastUsedAt: null },
        { id: t2, useCount: 0, lastUsedAt: null },
      ]);
      const once = await call("A", "POST", uses(t2));
      expect(once.status).toBe(200);
      expect(once.body).toEqual({
        id: t2,
        useCount: 1,
        lastUsedAt: expect.stringMatching(/:00\.000Z$/u),
      });
      expect((await call("A", "POST", uses(t2))).body.useCount).toBe(2);
      // The most used first; a template never used last.
      expect((await call("A", "GET", "teacher/comment-bank-usage")).body.entries).toMatchObject([
        { id: t2, useCount: 2 },
        { id: t1, useCount: 0, lastUsedAt: null },
      ]);
      // On equal counts the latest use comes first.
      await call("A", "POST", uses(t1));
      await call("A", "POST", uses(t1));
      expect((await call("A", "GET", "teacher/comment-bank-usage")).body.entries).toMatchObject([
        { id: t1, useCount: 2 },
        { id: t2, useCount: 2 },
      ]);
      // Another teacher, another institution and a student use nothing of A's, and read none of it.
      for (const stranger of ["B", "I", "D"]) {
        expect((await call(stranger, "POST", uses(t1))).status).toBe(404);
      }
      expect((await call("B", "GET", "teacher/comment-bank-usage")).body.entries).toEqual([]);
      expect((await call("A", "POST", uses("6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c99"))).status).toBe(
        404,
      );
      expect((await call("A", "POST", uses("nije-id"))).status).toBe(404);
      expect((await call("X", "GET", "teacher/comment-bank-usage")).status).toBe(401);
      expect(
        ((await call("A", "GET", "teacher/comment-bank-usage")).body.entries as Json[])[0],
      ).toMatchObject({
        useCount: 2,
      });

      // (b) NAST-4: the teacher of the work confirms a plan for a revision of the work.
      const plans = `works/${DOCUMENT}/revision-plans`;
      const items = [{ text: "Dopuniti uvod." }, { text: "Popraviti popis izvora.", nodeId: NODE }];
      expect((await call("A", "GET", plans)).body).toEqual({ plans: [] });
      // The revision must be one of this work; a revision of another work is 422.
      for (const revision of [9999, 2]) {
        expect((await call("A", "POST", plans, { revision, items })).status).toBe(422);
      }
      // The student, another student, a teacher of another course and of another institution read it as missing.
      for (const stranger of ["D", "E", "B", "I"]) {
        expect((await call(stranger, "POST", plans, { revision: 1, items })).status).toBe(404);
      }
      expect((await call("X", "POST", plans, { revision: 1, items })).status).toBe(401);
      expect(
        (await call("A", "POST", plans, { revision: 1, items: [{ text: "  " }] })).status,
      ).toBe(422);

      const created = await call("A", "POST", plans, { revision: 1, items });
      expect(created.status).toBe(201);
      const plan = created.body;
      expect(plan).toMatchObject({
        revision: 1,
        createdAt: expect.stringMatching(/:00\.000Z$/u),
        items: [
          { position: 1, text: "Dopuniti uvod.", nodeId: null, steps: [] },
          { position: 2, text: "Popraviti popis izvora.", nodeId: NODE, steps: [] },
        ],
      });
      const [item1, item2] = (plan.items as Json[]).map((item) => item.id as string) as [
        string,
        string,
      ];
      // The student and the teacher read the same list.
      const [asStudent, asTeacher] = await Promise.all([
        call("D", "GET", plans),
        call("A", "GET", plans),
      ]);
      expect(asStudent.status).toBe(200);
      expect(asStudent.body).toEqual(asTeacher.body);
      expect(asTeacher.body).toEqual({ plans: [plan] });
      for (const stranger of ["E", "B", "I"]) {
        expect((await call(stranger, "GET", plans)).status).toBe(404);
      }
      expect((await call("A", "GET", "works/doc-nema/revision-plans")).status).toBe(404);
      expect((await call("X", "GET", plans)).status).toBe(401);

      const steps = (item: string, planId = plan.id as string) =>
        `${plans}/${planId}/items/${item}/steps`;
      const response = { kind: "response", state: "revised", text: "Uvod je dopunjen." };
      const returned = { kind: "decision", state: "returned", text: "Nedostaje izvor." };
      // Nothing yet: only the owning student may answer first, the teacher may not decide.
      expect((await call("A", "POST", steps(item1), response)).status).toBe(404);
      expect((await call("D", "POST", steps(item1), returned)).status).toBe(404);
      expect(
        (await call("A", "POST", steps(item1), { kind: "decision", state: "accepted" })).status,
      ).toBe(409);
      for (const stranger of ["E", "B", "I"]) {
        expect((await call(stranger, "POST", steps(item1), response)).status).toBe(404);
      }
      expect((await call("X", "POST", steps(item1), response)).status).toBe(401);
      const one = await call("D", "POST", steps(item1), response);
      expect(one).toMatchObject({
        status: 201,
        body: { seq: 1, kind: "response", state: "revised", text: "Uvod je dopunjen." },
      });
      // After a response: the student cannot answer again; the teacher decides, the student does not.
      expect(
        (await call("D", "POST", steps(item1), { kind: "response", state: "kept" })).status,
      ).toBe(409);
      expect((await call("A", "POST", steps(item1), response)).status).toBe(404);
      expect((await call("D", "POST", steps(item1), returned)).status).toBe(404);
      // A reason is required with a return and refused with an acceptance (before the database).
      expect(
        (await call("A", "POST", steps(item1), { kind: "decision", state: "returned" })).status,
      ).toBe(422);
      expect(
        (
          await call("A", "POST", steps(item1), {
            kind: "decision",
            state: "accepted",
            text: "Razlog.",
          })
        ).status,
      ).toBe(422);
      const two = await call("A", "POST", steps(item1), returned);
      expect(two).toMatchObject({
        status: 201,
        body: { seq: 2, kind: "decision", state: "returned", text: "Nedostaje izvor." },
      });
      // A decision after a decision is out of order; the student answers again after a return.
      expect(
        (await call("A", "POST", steps(item1), { kind: "decision", state: "accepted" })).status,
      ).toBe(409);
      // ARH-S9b: the key answers with the step it wrote, also once the teacher has decided.
      const keyed = { kind: "response", state: "kept", requestKey: randomUUID() };
      const three = await call("D", "POST", steps(item1), keyed);
      expect(three).toMatchObject({
        status: 201,
        body: { seq: 3, kind: "response", state: "kept", text: null },
      });
      const four = await call("A", "POST", steps(item1), { kind: "decision", state: "accepted" });
      expect(four).toMatchObject({
        status: 201,
        body: { seq: 4, kind: "decision", state: "accepted", text: null },
      });
      expect(await call("D", "POST", steps(item1), keyed)).toMatchObject({
        status: 201,
        body: three.body,
      });
      expect((await call("D", "POST", steps(item1), { ...keyed, text: "Drugo." })).status).toBe(
        409,
      );
      expect((await call("A", "POST", steps(item1), keyed)).status).toBe(404);
      // After an acceptance nothing follows.
      expect((await call("D", "POST", steps(item1), response)).status).toBe(409);
      expect((await call("A", "POST", steps(item1), returned)).status).toBe(409);
      expect(
        (await call("A", "POST", steps(item1), { kind: "decision", state: "accepted" })).status,
      ).toBe(409);
      // The other item of the plan has its own chain.
      expect(
        (await call("A", "POST", steps(item2), { kind: "decision", state: "accepted" })).status,
      ).toBe(409);

      // An item of another plan, an unknown plan or item, an unknown work: a missing one.
      const other = await call("A", "POST", plans, {
        revision: 1,
        items: [{ text: "Druga izmišljena stavka." }],
      });
      expect(other.status).toBe(201);
      const otherItem = (other.body.items as Json[])[0]!.id as string;
      expect(
        (await call("D", "POST", steps(item2, other.body.id as string), response)).status,
      ).toBe(404);
      expect((await call("D", "POST", steps(otherItem), response)).status).toBe(404);
      const nobody = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c98";
      expect((await call("D", "POST", steps(nobody), response)).status).toBe(404);
      expect((await call("D", "POST", steps(item2, nobody), response)).status).toBe(404);
      expect(
        (
          await call(
            "D",
            "POST",
            `works/doc-nema/revision-plans/${plan.id}/items/${item2}/steps`,
            response,
          )
        ).status,
      ).toBe(404);
      expect((await call("D", "POST", steps("nije-id"), response)).status).toBe(404);

      const list = await call("D", "GET", plans);
      expect(list.body).toEqual((await call("A", "GET", plans)).body);
      const [firstPlan, secondPlan] = list.body.plans as [PlanBody, PlanBody];
      expect(firstPlan.id).toBe(plan.id);
      expect(secondPlan.id).toBe(other.body.id);
      expect(firstPlan.items[0]!.steps.map((s) => [s.seq, s.kind, s.state, s.text])).toEqual([
        [1, "response", "revised", "Uvod je dopunjen."],
        [2, "decision", "returned", "Nedostaje izvor."],
        [3, "response", "kept", null],
        [4, "decision", "accepted", null],
      ]);
      expect(firstPlan.items[1]!.steps).toEqual([]);
      expect(secondPlan.items[0]!.steps).toEqual([]);

      // Same paragraph and identical instructions. Only the thread ID distinguishes the sources.
      const anchor = {
        nodeId: NODE,
        quote: "uvod",
        startHint: 0,
        endHint: 4,
        prefix: "",
        suffix: "",
      };
      const comment = (actor: string) =>
        withActor(actor.repeat(43), async (tx) => {
          const { rows } = await tx.query<{ id: string }>(
            "SELECT collaboration.create_revision_comment($1, $2, $3::jsonb, 1) AS id",
            [DOCUMENT, "Provjeri uvod.", JSON.stringify(anchor)],
          );
          return rows[0]!.id;
        });
      const firstSource = await comment("A");
      const secondSource = await comment("A");
      const entry = { text: "Promijeni uvod.", nodeId: NODE, threadId: secondSource };
      for (const bad of [
        { ...entry, nodeId: null },
        { ...entry, threadId: await comment("D") },
        { ...entry, threadId: NODE },
      ]) {
        expect((await call("A", "POST", plans, { revision: 1, items: [entry, bad] })).status).toBe(
          422,
        );
      }
      const linkedItems = [entry, { ...entry, threadId: firstSource }];
      const published = await call("A", "POST", plans, { revision: 1, items: linkedItems });
      expect(published.status).toBe(201);
      expect(published.body.items).toMatchObject(linkedItems);
      for (const actor of ["A", "D"]) {
        const fetched = await call(actor, "GET", plans, undefined, true);
        expect(fetched.body.linked).toBe(true);
        expect(fetched.body.plans).toHaveLength(3);
        expect((fetched.body.plans as Json[])[2]).toEqual(published.body);
        expect(JSON.stringify((await call(actor, "GET", plans)).body)).not.toContain("threadId");
      }

      // (c) NAST-5: the kind and the deadline of an agreed task, written with it.
      const record = await call("A", "POST", `works/${DOCUMENT}/consultation-records`, {
        heldOn: "2026-11-18",
        revision: 1,
        topic: "Izmišljena struktura rada",
        agreement: "Dodati zaključak.",
      });
      expect(record.status).toBe(201);
      const tasks = `works/${DOCUMENT}/consultation-records/${record.body.id as string}/tasks`;
      const listTasks = `works/${DOCUMENT}/consultation-tasks`;
      expect(
        (await call("D", "POST", tasks, { text: "Studentov zadatak.", kind: "student_task" }))
          .status,
      ).toBe(404);
      const detailed = await call("A", "POST", tasks, {
        text: "Dopuniti popis izvora.",
        kind: "student_task",
        dueOn: "2026-11-25",
      });
      expect(detailed.status).toBe(201);
      expect(detailed.body).toMatchObject({
        position: 1,
        kind: "student_task",
        dueOn: "2026-11-25",
      });
      // Only a kind, only a day, and neither.
      const onlyKind = await call("A", "POST", tasks, {
        text: "Odgovoriti na pitanje.",
        kind: "open_question",
      });
      expect(onlyKind.body).toMatchObject({ kind: "open_question", dueOn: null });
      const onlyDay = await call("A", "POST", tasks, {
        text: "Poslati nacrt.",
        dueOn: "2026-11-18",
      });
      expect(onlyDay.body).toMatchObject({ kind: null, dueOn: "2026-11-18" });
      const plain = await call("A", "POST", tasks, { text: "Običan zadatak." });
      expect(plain.status).toBe(201);
      expect(plain.body).toMatchObject({ position: 4, kind: null, dueOn: null });
      // A day before the meeting, one that does not exist, more than five years after and a kind that is none.
      for (const bad of [
        { dueOn: "2026-11-17" },
        { dueOn: "2026-02-30" },
        { dueOn: "2031-11-19" },
        { kind: "nepoznata" },
      ]) {
        expect(
          (await call("A", "POST", tasks, { text: "Neispravan zadatak.", ...bad })).status,
        ).toBe(422);
      }
      // The refused ones left nothing behind.
      const read = await call("A", "GET", listTasks);
      expect(read.status).toBe(200);
      expect((read.body.tasks as Json[]).map((t) => [t.text, t.kind, t.dueOn])).toEqual([
        ["Dopuniti popis izvora.", "student_task", "2026-11-25"],
        ["Odgovoriti na pitanje.", "open_question", null],
        ["Poslati nacrt.", null, "2026-11-18"],
        ["Običan zadatak.", null, null],
      ]);
      expect((await call("D", "GET", listTasks)).body).toEqual(read.body);
      expect((await call("E", "GET", listTasks)).status).toBe(404);
      // Marking answers the task with its kind and deadline too.
      const marked = await call("A", "POST", `${listTasks}/${detailed.body.id as string}/mark`, {
        done: true,
      });
      expect(marked.status).toBe(200);
      expect(marked.body).toMatchObject({ done: true, kind: "student_task", dueOn: "2026-11-25" });
      const markedPlain = await call("A", "POST", `${listTasks}/${plain.body.id as string}/mark`, {
        done: true,
      });
      expect(markedPlain.body).toMatchObject({ done: true, kind: null, dueOn: null });
    } finally {
      await server.close();
      await queue;
    }
  } finally {
    await db.close();
  }
});
