// NF-N-SKUPNO-SRV: the return for revision and the publishing of drafts on several works of one
// assignment, on a real server over the real database (app.teacher_work_get,
// app.return_work_for_revision, collaboration.list_comment_drafts and publish_comments). Vesna,
// teacher of Z1, names Ana's submitted work (doc-a) and Dora's work without a submission (doc-d):
// doc-a is returned, a record of its own, and doc-d skipped with its reason; her drafts on doc-a
// are published, doc-d skipped. A work of another faculty refuses the whole request with 404 and
// nothing is written; another teacher, the student owner and an unknown assignment read the same
// 404 (C-23); a repeated id is 422; the same requestKey answers the same items without writing,
// another body under it is 409. Only the fixtures of db/main/tests (invented people) are used.
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import { createAccountOf, type WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { REPLAY_BOUNDS } from "./bulk.ts";
import { createReturnForRevisionRoutesFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const Z1 = "00000000-0000-4000-8000-0000000000a1";
const NONE = "00000000-0000-4000-8000-00000000ffff";
const KEY = "00000000-0000-4000-8000-0000000000b1";
const KEY2 = "00000000-0000-4000-8000-0000000000b2";

// Dora's work on Z1, without a submission, beside Ana's doc-a of the evidence fixture.
const DORA_WORK = `
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES
  ('project-d', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'));
INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash) VALUES
  ('doc-d', pg_temp.id('fak_a'), 'project-d', pg_temp.id('dora'), pg_temp.h('e'));
INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash) VALUES
  ('doc-d', pg_temp.id('fak_a'), 0, pg_temp.id('dora'), pg_temp.h('e'));
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS evidence.evidence_document_current_revision_fkey DEFERRED;
`;

type Item = { documentId: string; outcome: string; reason?: string; published?: number };
type Answer = { status: number; body: { items: Item[]; code?: string } };
type ReturnRow = { submissionId: string; documentId: string; comment: string };

let db: TestDatabase;
let server: Running | undefined;
let base = "";
let fixtureReturns: ReturnRow[];
let submissionId: string;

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

async function tokenOf(person: string): Promise<string> {
  const { rows } = await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [
    person,
  ]);
  return rows[0]!.token;
}
async function ask(person: string, sql: string): Promise<string | undefined> {
  const { rows } = await db.query<{ answer: string }>("SELECT pg_temp.ask($1, $2) AS answer", [
    person,
    sql,
  ]);
  return rows[0]?.answer;
}

beforeEach(async () => {
  db = await createTestDatabase("main", { authority: true });
  await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
  await db.exec(
    readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
      /^\\ir institution\.inc\r?\n/mu,
      "",
    ),
  );
  await db.exec(DORA_WORK);
  fixtureReturns = await returnRows();
  // Revision 1 of Ana's work, then her submission of it.
  const { rows } = await db.query<{ answer: string }>(
    "SELECT pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a',64), repeat('d',64), repeat('b',64)) AS answer",
  );
  expect(rows[0]?.answer).toBe("reserved");
  expect(await ask("ana", "SELECT outcome FROM app.request_submission('doc-a', 1)")).toBe(
    "requested",
  );
  expect(
    await ask(
      "ana",
      "SELECT outcome FROM app.record_submission((SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a' ORDER BY attempt DESC LIMIT 1), pg_temp.h('d'))",
    ),
  ).toBe("recorded");
  const submitted = await ask(
    "vesna",
    "SELECT submission_id FROM app.submission_acceptance('doc-a', NULL)",
  );
  expect(submitted).toEqual(expect.any(String));
  submissionId = submitted!;
  expect(fixtureReturns.some((row) => row.submissionId === submissionId)).toBe(false);
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: createReturnForRevisionRoutesFor({ withActor }),
  });
  base = `http://127.0.0.1:${server.port}/api/v1`;
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  await db.close();
});

async function post(
  path: "returns-for-revision" | "comments-publish",
  person: string,
  assignment: string,
  body: Record<string, unknown>,
): Promise<Answer> {
  const res = await fetch(`${base}/teacher/assignments/${assignment}/${path}`, {
    method: "POST",
    headers: {
      cookie: `__Host-ductus_session=${await tokenOf(person)}`,
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    },
    body: JSON.stringify({ requestKey: KEY, ...body }),
  });
  return { status: res.status, body: (await res.json()) as Answer["body"] };
}
const returns = (person: string, assignment: string, body: Record<string, unknown>) =>
  post("returns-for-revision", person, assignment, { comment: "Dopuni uvod.", ...body });
const publish = (person: string, assignment: string, body: Record<string, unknown>) =>
  post("comments-publish", person, assignment, body);

async function returnRows(): Promise<ReturnRow[]> {
  const { rows } = await db.query<ReturnRow>(
    'SELECT submission_id AS "submissionId", document_id AS "documentId", comment FROM evidence.submission_return ORDER BY submission_id',
  );
  return rows;
}

async function expectReturns(expected: ReturnRow[]): Promise<void> {
  const rows = await returnRows();
  expect(rows.filter((row) => row.submissionId !== submissionId)).toEqual(fixtureReturns);
  expect(rows.filter((row) => row.submissionId === submissionId)).toEqual(expected);
}

async function expectNewReturn(): Promise<void> {
  await expectReturns([{ submissionId, documentId: "doc-a", comment: "Dopuni uvod." }]);
}
async function draftOn(documentId: string, text: string): Promise<void> {
  await withActor(await tokenOf("vesna"), (tx) =>
    tx.query("SELECT collaboration.create_comment_draft_v2($1, $2, NULL, 'sugg')", [
      documentId,
      text,
    ]),
  );
}
async function draftsOn(documentId: string): Promise<number> {
  return withActor(
    await tokenOf("vesna"),
    async (tx) =>
      (await tx.query("SELECT comment_id FROM collaboration.list_comment_drafts($1)", [documentId]))
        .rows.length,
  );
}

describe("returns for revision of several works", () => {
  it("reads one ordered snapshot and rejects stale submissions before returning the selection", async () => {
    const documentIds = ["doc-d", "doc-a"];
    const url = `${base}/teacher/assignments/${Z1}/submission-ids`;
    const snapshot = await fetch(url, {
      method: "POST",
      headers: {
        cookie: `__Host-ductus_session=${await tokenOf("vesna")}`,
        origin: ORIGIN,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: JSON.stringify({ documentIds }),
    });
    expect(snapshot.status).toBe(200);
    expect(await snapshot.json()).toEqual({
      items: [
        { documentId: "doc-d", submissionId: null, revision: null },
        { documentId: "doc-a", submissionId, revision: 1 },
      ],
    });
    // doc-a is locked first. A mismatch on doc-d must prevent the first write.
    for (const expectedSubmissionIds of [
      [NONE, submissionId],
      [null, NONE],
      [null, null],
    ]) {
      const stale = await returns("vesna", Z1, { documentIds, expectedSubmissionIds });
      expect(stale.status).toBe(409);
      await expectReturns([]);
    }
    const fresh = await returns("vesna", Z1, {
      documentIds,
      expectedSubmissionIds: [null, submissionId],
    });
    expect(fresh.status).toBe(200);
    expect(fresh.body.items.map((item) => [item.documentId, item.outcome])).toEqual([
      ["doc-d", "skipped"],
      ["doc-a", "returned"],
    ]);
    await expectNewReturn();
  });

  it("returns the submitted work and skips the one without a submission, in the order sent", async () => {
    const made = await returns("vesna", Z1, { documentIds: ["doc-d", "doc-a"] });
    expect(made.status).toBe(200);
    expect(made.body.items).toEqual([
      { documentId: "doc-d", outcome: "skipped", reason: "not_submitted" },
      {
        documentId: "doc-a",
        outcome: "returned",
        return: expect.objectContaining({
          state: "returned_for_revision",
          round: 1,
          comment: "Dopuni uvod.",
          revisionDueAt: null,
        }),
      },
    ]);
    await expectNewReturn();
  });

  it("a work of another faculty refuses the whole request with 404 and returns nothing", async () => {
    const refused = await returns("vesna", Z1, { documentIds: ["doc-a", "doc-b"] });
    expect(refused.status).toBe(404);
    await expectReturns([]);
  });

  it("another teacher, the student owner and an unknown assignment read the same 404", async () => {
    for (const [person, assignment] of [
      ["marko", Z1],
      ["ana", Z1],
      ["vesna", NONE],
    ] as const) {
      expect((await returns(person, assignment, { documentIds: ["doc-a"] })).status).toBe(404);
    }
    await expectReturns([]);
  });

  it("a repeated id is 422 and returns nothing", async () => {
    expect((await returns("vesna", Z1, { documentIds: ["doc-a", "doc-a"] })).status).toBe(422);
    await expectReturns([]);
  });

  it("the same requestKey answers the same items without writing; another body under it is 409", async () => {
    const first = await returns("vesna", Z1, { documentIds: ["doc-a", "doc-d"] });
    const again = await returns("vesna", Z1, { documentIds: ["doc-a", "doc-d"] });
    expect(first.status).toBe(200);
    expect(again).toEqual(first);
    await expectNewReturn();
    expect((await returns("vesna", Z1, { documentIds: ["doc-a"] })).status).toBe(409);
    // A new key asks the database again: the work has no live submission any more.
    const later = await returns("vesna", Z1, { requestKey: KEY2, documentIds: ["doc-a"] });
    expect(later.body.items).toEqual([
      { documentId: "doc-a", outcome: "skipped", reason: "not_submitted" },
    ]);
    await expectNewReturn();
  });
});

describe("publishing the drafts on several works", () => {
  it("publishes every own draft of a work and skips a work without one", async () => {
    await draftOn("doc-a", "Izmišljeni prvi komentar.");
    await draftOn("doc-a", "Izmišljeni drugi komentar.");
    const made = await publish("vesna", Z1, { documentIds: ["doc-a", "doc-d"] });
    expect(made).toEqual({
      status: 200,
      body: {
        items: [
          { documentId: "doc-a", outcome: "published", published: 2 },
          { documentId: "doc-d", outcome: "skipped", reason: "no_drafts" },
        ],
      },
    });
    expect(await draftsOn("doc-a")).toBe(0);
  });

  it("a work of another faculty refuses the whole request with 404 and publishes nothing", async () => {
    await draftOn("doc-a", "Izmišljeni komentar.");
    const refused = await publish("vesna", Z1, { documentIds: ["doc-a", "doc-b"] });
    expect(refused.status).toBe(404);
    expect(await draftsOn("doc-a")).toBe(1);
  });

  it("another teacher, the student owner and an unknown assignment read the same 404", async () => {
    await draftOn("doc-a", "Izmišljeni komentar.");
    for (const [person, assignment] of [
      ["marko", Z1],
      ["ana", Z1],
      ["vesna", NONE],
    ] as const) {
      expect((await publish(person, assignment, { documentIds: ["doc-a"] })).status).toBe(404);
    }
    expect(await draftsOn("doc-a")).toBe(1);
  });

  it("the same requestKey answers the same items without publishing again", async () => {
    await draftOn("doc-a", "Izmišljeni komentar.");
    const first = await publish("vesna", Z1, { documentIds: ["doc-a"] });
    await draftOn("doc-a", "Izmišljeni kasniji nacrt.");
    const again = await publish("vesna", Z1, { documentIds: ["doc-a"] });
    expect(again).toEqual(first);
    expect(await draftsOn("doc-a")).toBe(1);
  });
});

describe("the kept answers of an account", () => {
  // A second session of Vesna's account, under the name vesna2.
  beforeEach(async () => {
    await db.exec(`
      INSERT INTO tok VALUES ('vesna2', repeat('W', 43));
      INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
      SELECT sha256(convert_to(repeat('W', 43), 'UTF8')), id, institution_id, now() + interval '1 hour'
      FROM person WHERE name = 'vesna';`);
  });

  it("two sessions of a person are one account, another person is another, no session is none", async () => {
    const accountOf = createAccountOf(withActor);
    const vesna = await accountOf(await tokenOf("vesna"));
    expect(await accountOf(await tokenOf("vesna2"))).toBe(vesna);
    expect(await accountOf(await tokenOf("marko"))).not.toBe(vesna);
    await expect(accountOf(await tokenOf("unknown"))).rejects.toThrow();
  });

  it("the bound of the routes counts both sessions together", async () => {
    const publish = (person: string, n: number) =>
      post("comments-publish", person, Z1, {
        requestKey: `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`,
        documentIds: ["doc-a"],
      });
    const first = await publish("vesna", 0);
    expect(first.body.items).toEqual([
      { documentId: "doc-a", outcome: "skipped", reason: "no_drafts" },
    ]);
    for (let n = 1; n <= REPLAY_BOUNDS.keysPerAccount; n += 1) {
      expect((await publish("vesna2", n)).status).toBe(200);
    }
    // The first key left, so a draft written since is published under it.
    await draftOn("doc-a", "Izmišljeni kasniji nacrt.");
    expect((await publish("vesna", 0)).body.items).toEqual([
      { documentId: "doc-a", outcome: "published", published: 1 },
    ]);
  });
});
