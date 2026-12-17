// The live defence of a work over HTTP on PostgreSQL (STUDIO-15-SRV): the
// routes, the port and the RPCs of 20261223970000 together. A teacher of the
// work opens a round on a claim, its student answers with another span as
// evidence, the teacher asks for the opposite stance, the student answers and
// the teacher concludes; both sides and a second teacher read the same steps,
// each with their own flags. A stale step is 409 and changes nothing, a person
// who is not of the work gets the same 404 on every route, and neither side
// can write on the other's route. The rules themselves (and a teacher no
// longer of the work) are pgTAP's, db/main/tests/384-work-defence.sql. All
// values are invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createWorkDefenceRoutesFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const institutionFixture = () =>
  readFileSync(new URL("institution.inc", FIXTURES), "utf8").replace(
    /^CREATE EXTENSION IF NOT EXISTS pgtap;\r?\n/mu,
    "",
  );

const ORIGIN = "https://ductura.example.invalid";
const WORK = "doc-a";
// One letter per person of the shared fixture, in the order of their ids.
const TEACHER = "A".repeat(43); // Vesna, teacher of K1
const OTHER_TEACHER = "B".repeat(43); // Marko, teacher of K1 from the day before
const STUDENT = "D".repeat(43); // Ana, the student of doc-a
const OTHER_STUDENT = "E".repeat(43);
const OTHER_TENANT = "I".repeat(43); // Petra, another institution
const CLAIM = {
  nodeId: "0f0e0d0c-0b0a-4000-8000-000000000001",
  quote: "120 studenata",
  prefix: "uzorak od ",
  suffix: " iz",
  startHint: 10,
  endHint: 23,
};
const EVIDENCE = {
  nodeId: "0f0e0d0c-0b0a-4000-8000-000000000001",
  quote: "anketa je provedena u svibnju",
  prefix: "Ta ",
  suffix: ".",
  startHint: 30,
  endHint: 59,
};
const OTHER_EVIDENCE = {
  nodeId: "0f0e0d0c-0b0a-4000-8000-000000000002",
  quote: "Tablica 2 prikazuje odgovore",
  prefix: "",
  suffix: " po",
  startHint: 0,
  endHint: 28,
};

type Step = {
  step: number;
  kind: string;
  text: string | null;
  anchor: unknown;
  feedback: string | null;
  own: boolean;
};
type Read = { revision: number; rounds: { round: number; state: string; steps: Step[] }[] };
const shape = (read: Read) =>
  read.rounds.map((round) => [
    round.round,
    round.state,
    round.steps.map((s) => `${s.step}:${s.kind}${s.own ? ":own" : ""}`),
  ]);

it("runs a round of the defence between the teacher and the student, over HTTP on PostgreSQL", async () => {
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
      routes: createWorkDefenceRoutesFor({ withActor }),
    });
    try {
      const base = `http://127.0.0.1:${server.port}/api/v1`;
      const cookie = (token: string) => `__Host-ductus_session=${token}`;
      const read = (token: string, work = WORK) =>
        fetch(`${base}/works/${work}/defence`, { headers: { cookie: cookie(token) } });
      const write = (side: "teacher" | "student", token: string, body: unknown, work = WORK) =>
        fetch(`${base}/${side}/works/${work}/defence`, {
          method: "POST",
          headers: {
            cookie: cookie(token),
            origin: ORIGIN,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        });
      const teacher = (token: string, body: unknown) => write("teacher", token, body);
      const student = (token: string, body: unknown) => write("student", token, body);
      const written = async (answer: Response) => {
        expect(answer.status).toBe(201);
        return (await answer.json()) as { round: number; step: number; revision: number };
      };
      const rounds = async (token: string) => {
        const answer = await read(token);
        expect(answer.status).toBe(200);
        expect(answer.headers.get("cache-control")).toBe("no-store");
        return (await answer.json()) as Read;
      };

      // Nothing yet, for both sides.
      expect(await rounds(TEACHER)).toEqual({ revision: 0, rounds: [] });
      expect(await rounds(STUDENT)).toEqual({ revision: 0, rounds: [] });

      // The teacher opens round 1 on a claim.
      expect(
        await written(
          await teacher(TEACHER, {
            action: "open",
            round: 1,
            after: 0,
            question: "Izmišljeno pitanje: koga ovakav uzorak ne obuhvaća?",
            claim: CLAIM,
          }),
        ),
      ).toEqual({ round: 1, step: 1, revision: 1 });

      // The student answers with another span as evidence.
      expect(
        await written(
          await student(STUDENT, {
            round: 1,
            after: 1,
            argument: "Izmišljeno obrazloženje: uzorak je prigodan.",
            evidence: EVIDENCE,
          }),
        ),
      ).toEqual({ round: 1, step: 2, revision: 2 });

      // The teacher asks for the opposite stance, with feedback on the answer.
      expect(
        await written(
          await teacher(TEACHER, {
            action: "counter",
            round: 1,
            after: 2,
            question: "Zastupajte suprotno stajalište.",
            feedback: "Izmišljena povratna informacija.",
          }),
        ),
      ).toEqual({ round: 1, step: 3, revision: 3 });

      // The student answers again, and the teacher concludes the round.
      expect(
        await written(
          await student(STUDENT, {
            round: 1,
            after: 3,
            argument: "Drukčije tumačenje otvara izmišljena tablica.",
            evidence: OTHER_EVIDENCE,
          }),
        ),
      ).toEqual({ round: 1, step: 4, revision: 4 });
      expect(
        await written(
          await teacher(TEACHER, {
            action: "conclude",
            round: 1,
            after: 4,
            feedback: "Izmišljeni zaključak obrane.",
          }),
        ),
      ).toEqual({ round: 1, step: 5, revision: 5 });

      // Both read the same steps, each with their own flags; a second teacher owns none.
      const byTeacher = await rounds(TEACHER);
      const byStudent = await rounds(STUDENT);
      const byOther = await rounds(OTHER_TEACHER);
      expect(byTeacher.revision).toBe(5);
      expect(shape(byTeacher)).toEqual([
        [1, "concluded", ["1:open:own", "2:reply", "3:counter:own", "4:reply", "5:conclude:own"]],
      ]);
      expect(shape(byStudent)).toEqual([
        [1, "concluded", ["1:open", "2:reply:own", "3:counter", "4:reply:own", "5:conclude"]],
      ]);
      expect(shape(byOther)).toEqual([
        [1, "concluded", ["1:open", "2:reply", "3:counter", "4:reply", "5:conclude"]],
      ]);
      const ownless = (read: Read) =>
        read.rounds.map((r) => r.steps.map(({ own: _own, ...rest }) => rest));
      expect(ownless(byStudent)).toEqual(ownless(byTeacher));
      expect(ownless(byOther)).toEqual(ownless(byTeacher));
      const [open, reply, counter, , conclude] = byTeacher.rounds[0]!.steps;
      expect(open).toMatchObject({
        text: "Izmišljeno pitanje: koga ovakav uzorak ne obuhvaća?",
        anchor: CLAIM,
        feedback: null,
      });
      expect(reply).toMatchObject({
        text: "Izmišljeno obrazloženje: uzorak je prigodan.",
        anchor: EVIDENCE,
        feedback: null,
      });
      expect(counter).toMatchObject({ anchor: null, feedback: "Izmišljena povratna informacija." });
      expect(conclude).toMatchObject({
        text: null,
        anchor: null,
        feedback: "Izmišljeni zaključak obrane.",
      });

      // A second round opens only on the next number, after the first one is closed.
      expect(
        (
          await teacher(OTHER_TEACHER, {
            action: "open",
            round: 1,
            after: 0,
            question: "Izmišljeno ponovno pitanje?",
            claim: CLAIM,
          })
        ).status,
      ).toBe(409);
      expect(
        await written(
          await teacher(OTHER_TEACHER, {
            action: "open",
            round: 2,
            after: 0,
            question: "Izmišljeno drugo pitanje?",
            claim: CLAIM,
          }),
        ),
      ).toEqual({ round: 2, step: 1, revision: 6 });

      // The database refuses what only it knows: the claim itself is no evidence (422).
      expect(
        (
          await student(STUDENT, {
            round: 2,
            after: 1,
            argument: "Izmišljeno.",
            evidence: { ...CLAIM, prefix: "", suffix: "" },
          })
        ).status,
      ).toBe(422);
      expect(
        await written(
          await student(STUDENT, {
            round: 2,
            after: 1,
            argument: "Izmišljeno drugo obrazloženje.",
            evidence: EVIDENCE,
          }),
        ),
      ).toEqual({ round: 2, step: 2, revision: 7 });

      // A stale tab: the first teacher still sees step 1 of round 2 and is
      // refused, as is the student answering the same question twice.
      const staleFollowUp = await teacher(TEACHER, {
        action: "follow_up",
        round: 2,
        after: 1,
        question: "Izmišljeno zakašnjelo pitanje?",
        feedback: null,
      });
      expect(staleFollowUp.status).toBe(409);
      expect(((await staleFollowUp.json()) as { code: string }).code).toBe("conflict");
      expect(
        (
          await student(STUDENT, {
            round: 2,
            after: 1,
            argument: "Izmišljeno ponovljeno obrazloženje.",
            evidence: OTHER_EVIDENCE,
          })
        ).status,
      ).toBe(409);
      // A teacher who saw the answer goes on; the stale tab changed nothing.
      expect(
        await written(
          await teacher(TEACHER, {
            action: "stop",
            round: 2,
            after: 2,
            feedback: null,
          }),
        ),
      ).toEqual({ round: 2, step: 3, revision: 8 });
      const closed = await rounds(STUDENT);
      expect(closed.revision).toBe(8);
      expect(shape(closed).at(-1)).toEqual([2, "stopped", ["1:open", "2:reply:own", "3:stop"]]);

      // Neither side writes on the other's route: the same 404 as a stranger's.
      const before = JSON.stringify(await (await read(TEACHER)).json());
      const asStudent = await teacher(STUDENT, {
        action: "open",
        round: 3,
        after: 0,
        question: "Izmišljeno?",
        claim: CLAIM,
      });
      expect(asStudent.status).toBe(404);
      expect(((await asStudent.json()) as { code: string }).code).toBe("not_found");
      expect(
        (
          await student(TEACHER, {
            round: 3,
            after: 1,
            argument: "Izmišljeno.",
            evidence: EVIDENCE,
          })
        ).status,
      ).toBe(404);

      // Another student, another institution's person and a work that is not there: 404 everywhere.
      for (const token of [OTHER_STUDENT, OTHER_TENANT]) {
        const answer = await read(token);
        expect(answer.status).toBe(404);
        expect(JSON.stringify(await answer.json())).not.toContain("uzorak");
        expect(
          (
            await teacher(token, {
              action: "open",
              round: 3,
              after: 0,
              question: "Izmišljeno?",
              claim: CLAIM,
            })
          ).status,
        ).toBe(404);
        expect(
          (
            await student(token, {
              round: 3,
              after: 1,
              argument: "Izmišljeno.",
              evidence: EVIDENCE,
            })
          ).status,
        ).toBe(404);
      }
      expect((await read(TEACHER, "doc-nema")).status).toBe(404);
      expect(
        (
          await write(
            "teacher",
            TEACHER,
            {
              action: "open",
              round: 3,
              after: 0,
              question: "Izmišljeno?",
              claim: CLAIM,
            },
            "doc-nema",
          )
        ).status,
      ).toBe(404);

      // Nothing the others tried was written.
      expect(JSON.stringify(await (await read(TEACHER)).json())).toBe(before);
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
});
