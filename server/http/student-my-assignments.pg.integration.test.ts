import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive } from "../../test-support/database/index.ts";
import type { WithActor } from "../database/index.ts";
import { createDatabases } from "./databases.ts";
import { createLayers } from "./pipeline.ts";
import { type Running, startServer } from "./start.ts";
import { createStudentAssignmentsRouteFor } from "./student-assignments.ts";
import { createStudentMyAssignmentsRouteFor } from "./student-my-assignments.ts";

const FIXTURES = new URL("../../db/main/tests/fixtures/", import.meta.url);
const institution = readFileSync(new URL("institution.inc", FIXTURES), "utf8");
const evidence = readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
  /^\\ir institution\.inc\r?\n/mu,
  "",
);
const assignmentId = "00000000-0000-4000-8000-0000000000a1";
const otherAssignmentId = "00000000-0000-4000-8000-0000000000a3";
const courseId = "00000000-0000-4000-8000-0000000000c1";
const origin = "https://ductura.example.invalid";

it("returns only the caller's dates and actual recorded work state through HTTP and ductus_app", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let server: Running | undefined;
  try {
    await db.exec(institution);
    await db.exec(evidence);
    const { rows: actors } = await db.query<{ name: string; token: string }>(
      "SELECT name, token FROM tok",
    );
    const tokens = new Map(actors.map(({ name, token }) => [name, token]));
    const withActor: WithActor = (token, run) =>
      exclusive(db, async () => {
        await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
        await db.exec("SET LOCAL ROLE ductus_app");
        try {
          return await run({
            async query<Row>(text: string, values?: readonly unknown[]) {
              const { rows } = await db.query<Row>(text, [...(values ?? [])]);
              return { rows, rowCount: rows.length };
            },
          });
        } finally {
          await db.exec("RESET ROLE");
        }
      });
    server = await startServer({
      host: "127.0.0.1",
      port: 0,
      layers: createLayers({ expectedOrigin: origin }),
      databases: createDatabases(),
      routes: [
        createStudentMyAssignmentsRouteFor({ withActor }),
        createStudentAssignmentsRouteFor({ withActor }),
      ],
    });
    const read = (actor: string, route = "my-assignments") =>
      fetch(`http://127.0.0.1:${server!.port}/api/v1/student/${route}`, {
        headers: tokens.get(actor)
          ? {
              cookie: `__Host-ductus_session=${tokens.get(actor)}`,
              "sec-fetch-site": "same-origin",
            }
          : {},
      });
    const call = async (actor: string, sql: string) => {
      const { rows } = await db.query<{ answer: string }>("SELECT pg_temp.ask($1, $2) AS answer", [
        actor,
        sql,
      ]);
      return rows[0]?.answer;
    };
    const student = async (actor: string, state: string) => {
      const response = await read(actor);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({
        assignments: [
          { ...base, dueAt: actor === "ana" ? personalDue : base.dueAt, workState: state },
        ],
      });
    };

    const {
      rows: [dates],
    } = await db.query<{ opens: Date; due: Date; extended: Date }>(
      "SELECT opens_at AS opens, due_at AS due, now() + interval '40 days' AS extended FROM institution.assignment_version WHERE assignment_id = pg_temp.id('z1') AND version_no = 2",
    );
    const base = {
      assignmentId,
      title: "Z1",
      courseId,
      courseName: "K1",
      opensAt: dates!.opens.toISOString(),
      dueAt: dates!.due.toISOString(),
    };
    const personalDue = dates!.extended.toISOString();
    expect(
      await call(
        "vesna",
        "SELECT id::text FROM institution.extend_assignment_deadline({z1}, {ana}, now() + interval '40 days', 'justified')",
      ),
    ).toMatch(/^[a-f0-9-]{36}$/u);
    await student("ana", "in_progress");
    await student("dora", "not_started");
    const foreign = await read("tomo");
    expect(foreign.status).toBe(200);
    expect(await foreign.json()).toMatchObject({
      assignments: [{ assignmentId: otherAssignmentId, workState: "in_progress" }],
    });
    for (const actor of ["vesna", "marko"]) {
      const empty = await read(actor);
      expect(empty.status).toBe(200);
      expect(await empty.json()).toEqual({ assignments: [] });
    }
    for (const actor of ["anon", "expired", "closed", "unknown"]) {
      expect((await read(actor)).status).toBe(401);
    }

    const legacy = await read("ana", "assignments");
    expect(legacy.status).toBe(200);
    expect(await legacy.json()).toEqual({
      courses: [
        {
          id: courseId,
          name: "K1",
          academicYear: "2026/2027",
          assignments: [
            {
              id: assignmentId,
              title: "Z1",
              dueAt: base.dueAt,
              noticeFirst: false,
              workType: "essay",
              extendedDueAt: personalDue,
              documentKind: "text",
              workKind: "text",
            },
          ],
        },
      ],
    });

    const {
      rows: [commit],
    } = await db.query<{ outcome: string }>(
      "SELECT pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a',64), repeat('d',64), repeat('b',64)) AS outcome",
    );
    expect(commit?.outcome).toBe("reserved");
    const request = () => call("ana", "SELECT outcome FROM app.request_submission('doc-a', 1)");
    const record = () =>
      call(
        "ana",
        "SELECT outcome FROM app.record_submission((SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a' ORDER BY attempt DESC LIMIT 1), pg_temp.h('d'))",
      );
    expect(await request()).toBe("requested");
    await student("ana", "in_progress");
    expect(await record()).toBe("recorded");
    await student("ana", "submitted");
    expect(
      await call(
        "vesna",
        "SELECT outcome FROM app.return_work_for_revision('doc-a', 'Private synthetic comment.', NULL)",
      ),
    ).toBe("returned");
    await student("ana", "returned");
    await student("dora", "not_started");
    expect(await request()).toBe("requested");
    await student("ana", "returned");
    expect(await record()).toBe("recorded");
    await student("ana", "submitted");

    await db.exec(`
      SET LOCAL ROLE ductus_evidence;
      INSERT INTO evidence.signing_key
        (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
      VALUES ('key-a', '1', '00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'receipt', 'Ed25519',
        'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('11', 32), 'hex'), 'base64'), '='), '+/', '-_'),
        date_trunc('minute', now()) - interval '1 day');
      RESET ROLE;
    `);
    const issuance = await call(
      "ana",
      `SELECT issuance_id::text FROM app.prepare_submission_receipt(
      (SELECT s.id FROM evidence.submission s JOIN evidence.submission_request q ON q.id = s.submission_request_id
        WHERE q.document_id = 'doc-a' ORDER BY q.attempt DESC LIMIT 1), 'key-a', '1')`,
    );
    expect(issuance).toMatch(/^[a-f0-9-]{36}$/u);
    await db.query("INSERT INTO ref VALUES ('issuance', $1)", [issuance]);
    expect(
      await call(
        "ana",
        `SELECT outcome FROM app.attach_submission_receipt({issuance},
      (SELECT payload_digest_sha256 FROM evidence.submission_receipt_issuance WHERE id = {issuance}),
      jsonb_build_object('algorithm','Ed25519','keyId','key-a','keyVersion','1','signatureEncoding','raw','signatureBase64Url',repeat('A',86)))`,
      ),
    ).toBe("attached");
    await student("ana", "submitted");
    expect(
      await call("ana", "SELECT outcome FROM app.withdraw_submission({z1}, 'key-a', '1')"),
    ).toBe("withdrawn");
    await student("ana", "in_progress");
    await student("dora", "not_started");

    await db.exec(`
      UPDATE institution.course_member SET member_to = now() + interval '1 second'
       WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('dora') AND member_to IS NULL;
    `);
    expect(await (await read("dora")).json()).toEqual({ assignments: [] });
  } finally {
    await server?.close();
    await db.close();
  }
});
