// IDE-F3-SRV-PREDAJA-BLOK: POST /api/v1/submission/v3 on a real server over
// the real database, with the real word-range reader
// (app.read_submission_word_source, 20261224820000) in front of a port that
// writes the request through app.request_submission. Z1's shared document is
// a team's: Ana holds its chain, Dora is a current member who is not the
// holder, Nina has left. A revision below the version's word_min never stops
// the submission (Daniel 18. 12. 2026, Ductus#2074 c.7837637082): for the
// holder and for Dora alike the request is written and the 200 warns with the
// bound and the count; Nina's click reads nothing, gets no warning and is the
// submission's own refusal. The reconstruction and the signed receipt of
// submitWork are not under test here: a written request answers with the
// receipt of the vector.
// Only the fixtures of db/main/tests (invented people, documents and texts).
import { readFileSync } from "node:fs";
import { connect } from "node:net";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../test-support/database/index.ts";
import {
  type ActorReader,
  createSubmissionDeclarationGate,
  createSubmissionWordRangeReader,
  type WithActor,
} from "../database/index.ts";

import { createDatabases } from "./databases.ts";
import { createLayers } from "./pipeline.ts";
import { type Running, startServer } from "./start.ts";
import { createSubmissionRoute, submissionPortFor, type SubmitWork } from "./submission.ts";

const FIXTURES = new URL("../../db/main/tests/fixtures/", import.meta.url);
const institution = readFileSync(new URL("institution.inc", FIXTURES), "utf8");
const evidence = readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
  /^\\ir institution\.inc\r?\n/mu,
  "",
);
const VECTOR = (
  JSON.parse(
    readFileSync(
      new URL("../contracts/vectors/submission.submit-third.post.json", import.meta.url),
      "utf8",
    ),
  ) as {
    vectors: {
      name: string;
      request: { headers: Record<string, string> };
      response: { body: { receipt: unknown } };
    }[];
  }
).vectors[0]!;

const ORIGIN = "https://ductura.example.invalid";
const WORD_MIN = 50;
// Revision 1 of the team's document: three words, an invented text.
const BODY = JSON.stringify({
  schemaVersion: 3,
  sources: [],
  nodes: [
    {
      id: "00000000-0000-4000-8000-000000000000",
      type: "paragraph",
      children: [{ type: "text", text: "Prvi izmišljeni odlomak", marks: [] }],
    },
  ],
});

let db: TestDatabase;
let server: Running | undefined;

async function ask(actor: string, sql: string): Promise<string | null> {
  const { rows } = await db.query<{ answer: string | null }>(
    "SELECT pg_temp.ask($1, $2) AS answer",
    [actor, sql],
  );
  return rows[0]?.answer ?? null;
}
// As 355's pg_temp.team_of: read outside the actor's session, passed as a literal.
async function teamOf(student: string): Promise<string> {
  const { rows } = await db.query<{ team: string }>(
    `SELECT team_id::text AS team FROM institution.work_team_members_now(pg_temp.id('z1'))
      WHERE student_id = pg_temp.id($1)`,
    [student],
  );
  return rows[0]!.team;
}

beforeEach(async () => {
  db = await createTestDatabase("main", { authority: true });
  await db.exec(institution);
  await db.exec(evidence);
  // As 355-team-submission.sql: Boris and Nina in K1, the notice acknowledged,
  // Z1's teams with one shared document.
  await db.exec(`
    INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
    SELECT pg_temp.id(n.who), pg_temp.id('fak_a'), n.given, n.family
      FROM (VALUES ('ana', 'Ana', 'Horvat'), ('dora', 'Dora', 'Babić'), ('nina', 'Nina', 'Kovač'))
           AS n (who, given, family);
    INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
    SELECT pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('nina'), 'student'
     WHERE NOT EXISTS (SELECT 1 FROM institution.course_member m
                        WHERE m.course_id = pg_temp.id('k1') AND m.user_id = pg_temp.id('nina'));
    INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
    SELECT pg_temp.id('z1'), 2, pg_temp.id(s.who), pg_temp.id('fak_a')
      FROM (VALUES ('dora'), ('nina')) AS s (who)
     WHERE NOT EXISTS (SELECT 1 FROM institution.notice_acknowledgment a
                        WHERE a.assignment_id = pg_temp.id('z1') AND a.version_no = 2
                          AND a.student_id = pg_temp.id(s.who));
    SET LOCAL ROLE ductus_identity;
    INSERT INTO institution.assignment_team_setting
      (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
    VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 3, 'student_choice', 'shared_document',
            pg_temp.id('vesna'));
    RESET ROLE;
  `);
  expect(await ask("ana", "SELECT 'ok' FROM app.team_action({z1}, 'create', NULL)")).toBe("ok");
  const team = await teamOf("ana");
  for (const who of ["dora", "nina"]) {
    expect(await ask(who, `SELECT 'ok' FROM app.team_action({z1}, 'join', '${team}')`)).toBe("ok");
  }
  expect(
    await ask(
      "ana",
      "SELECT outcome || ' ' || document_id FROM app.open_student_work({z1}, false)",
    ),
  ).toBe("opened doc-a");
  const committed = await db.query<{ outcome: string }>(
    `SELECT pg_temp.ask('ana', format(
       'SELECT outcome::text FROM app.commit_evidence_segment(%L, %L, 0, %L, %L, %L::jsonb, %L, %L, %L, NULL::jsonb, NULL::jsonb)',
       'pkg-a', 'tx-ana-1', pg_temp.sha(repeat('a', 64)), pg_temp.sha($1::text),
       pg_temp.descriptor('pkg-a', 'doc-a', 'seg-1', 1, 1, 1, repeat('1', 64), NULL, 123, 'session-ana')::text,
       repeat('1', 64), 'synthetic://pkg-a/tx-ana-1', $1::text)) AS outcome`,
    [BODY],
  );
  expect(committed.rows[0]?.outcome).toBe("reserved");
  expect(await ask("nina", "SELECT 'ok' FROM app.team_action({z1}, 'leave', NULL)")).toBe("ok");
  // A next version of Z1 with the word range; the members acknowledge it.
  await db.exec(`
    SET LOCAL ROLE ductus_identity;
    INSERT INTO institution.assignment_version (
      assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
      evidence_profile, import_allowed, created_by, word_min)
    SELECT v.assignment_id, v.version_no + 1, v.title, v.instructions, v.work_type, v.opens_at, v.due_at,
           v.ai_policy, v.ai_purposes, v.evidence_profile, v.import_allowed, v.created_by, ${WORD_MIN}
      FROM institution.assignment_version v
      JOIN institution.assignment a ON a.id = v.assignment_id AND a.current_version = v.version_no
     WHERE a.id = pg_temp.id('z1');
    UPDATE institution.assignment SET current_version = current_version + 1 WHERE id = pg_temp.id('z1');
    INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
    SELECT a.id, a.current_version, pg_temp.id(s), a.institution_id
      FROM institution.assignment a CROSS JOIN unnest(ARRAY['ana', 'dora', 'nina']) AS s
     WHERE a.id = pg_temp.id('z1');
    RESET ROLE;
  `);
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  await db.close();
});

// Fixture writes and reads share the rollback-only test transaction.
const withActor: WithActor = async (token, run) => {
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
};

// The click as submitWork makes it: a written request is submitted with the
// vector's receipt; a refused or failed request is 503 request.
const requestPort: SubmitWork = async (token, input) => {
  try {
    const outcome = await withActor(token, async (tx) => {
      const { rows } = await tx.query<{ outcome: string }>(
        "SELECT outcome FROM app.request_submission($1, $2)",
        [input.documentId, input.revision],
      );
      return rows[0]?.outcome;
    });
    if (outcome === "requested")
      return { status: "submitted", receipt: VECTOR.response.body.receipt };
    return { status: "unavailable", stage: "request", code: String(outcome) };
  } catch {
    return { status: "unavailable", stage: "request", code: "request_failed" };
  }
};

async function start() {
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: [
      createSubmissionRoute({
        submit: submissionPortFor(
          3,
          {
            gate: createSubmissionDeclarationGate(withActor),
            wordRange: createSubmissionWordRangeReader(withActor),
          },
          requestPort,
        ),
        actors: {} as ActorReader,
        recordActivity: async () => undefined,
        major: 3,
      }),
    ],
  });
}

async function post(actor: string): Promise<{ status: number; body: unknown }> {
  const { rows } = await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [
    actor,
  ]);
  const headers = {
    ...VECTOR.request.headers,
    cookie: `__Host-ductus_session=${rows[0]!.token}`,
  };
  const body = JSON.stringify({ documentId: "doc-a", revision: 1 });
  const head = [
    "POST /api/v1/submission/v3 HTTP/1.1",
    "host: 127.0.0.1",
    ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
    `content-length: ${Buffer.byteLength(body)}`,
  ].join("\r\n");
  return new Promise((resolve, reject) => {
    const socket = connect(server!.port, "127.0.0.1");
    let text = "";
    socket.write(`${head}\r\n\r\n${body}`);
    socket.on("data", (chunk: Buffer) => {
      text += chunk.toString("utf8");
      const [top = "", ...rest] = text.split("\r\n\r\n");
      const length = Number(/content-length: (\d+)/iu.exec(top)?.[1] ?? -1);
      const payload = rest.join("\r\n\r\n");
      if (length >= 0 && Buffer.byteLength(payload) >= length) {
        socket.destroy();
        resolve({ status: Number(top.split(" ")[1]), body: JSON.parse(payload) });
      }
    });
    socket.on("error", reject);
  });
}

async function requests(): Promise<number> {
  const { rows } = await db.query<{ n: string }>(
    "SELECT count(*)::text AS n FROM evidence.submission_request WHERE document_id = 'doc-a'",
  );
  return Number(rows[0]?.n);
}

const WARNED = {
  status: 200,
  body: {
    status: "submitted",
    receipt: VECTOR.response.body.receipt,
    warnings: [{ rule: "word_min", required: WORD_MIN, actual: 3 }],
  },
};

describe("the word range of a team's shared document", () => {
  it("submits for a current member who is not the holder, below word_min, and warns", async () => {
    await start();
    expect(await post("dora")).toEqual(WARNED);
    expect(await requests()).toBe(1);
  });

  it("submits for the holder the same way", async () => {
    await start();
    expect(await post("ana")).toEqual(WARNED);
    expect(await requests()).toBe(1);
  });

  it("reads nothing for a member who left: no warning, the submission refuses the click itself", async () => {
    await start();
    expect(await post("nina")).toEqual({
      status: 503,
      body: { status: "unavailable", stage: "request" },
    });
    expect(await requests()).toBe(0);
  });
});
