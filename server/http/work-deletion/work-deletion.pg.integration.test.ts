// ARH-D2 on a real database: the eight routes over the RPCs of migrations
// 20261226380000 and 20261226470000. Ana (doc-a) and Dora are students of fak-a, Tomo (doc-b) of
// fak-b; Vesna is a teacher and Iva the administrator of fak-a, Lea of fak-b
// (fixtures institution.inc and evidence-acceptance.inc). Nothing is erased by
// any of it. All persons, works and reasons are invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive, settled } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createWorkDeletionRoutesFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const institution = readFileSync(new URL("institution.inc", FIXTURES), "utf8");
const evidence = readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
  /^\\ir institution\.inc\r?\n/mu,
  "",
);
const ORIGIN = "https://ductura.example.invalid";
const STUDENT = "/api/v1/student";
const ADMIN = "/api/v1/institution/deletion-requests";
const VESNA = "A";
const IVA = "C";
const ANA = "D";
const DORA = "E";
const LEA = "H";
const NOBODY = "z";

type Answer = { status: number; body: Record<string, unknown> };
type World = {
  call: (actor: string, method: "GET" | "POST", path: string, body?: object) => Promise<Answer>;
  /** One value read as the test's own role. */
  value: (sql: string) => Promise<string>;
  /** One value read as a person of the fixture. */
  ask: (actor: string, sql: string) => Promise<string>;
};

async function world(run: (world: World) => Promise<void>) {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(institution);
    await db.exec(evidence);
    await db.exec("RESET ROLE");
    const withActor: WithActor = (token, work) =>
      exclusive(db, async () => {
        await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
        await db.exec("SET LOCAL ROLE ductus_app");
        try {
          return await work({
            async query<Row>(text: string, values?: readonly unknown[]) {
              const { rows } = await db.query<Row>(text, [...(values ?? [])]);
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
      layers: createLayers({ expectedOrigin: ORIGIN }),
      databases: createDatabases(),
      routes: createWorkDeletionRoutesFor({ withActor }),
    });
    try {
      await run({
        async call(actor, method, path, body = {}) {
          const got = await fetch(`http://127.0.0.1:${server.port}${path}`, {
            method,
            headers: {
              cookie: `__Host-ductus_session=${actor.repeat(43)}`,
              ...(method === "POST"
                ? {
                    origin: ORIGIN,
                    "sec-fetch-site": "same-origin",
                    "content-type": "application/json",
                  }
                : {}),
            },
            ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
          });
          const { requestId, ...rest } = (await got.json()) as Record<string, unknown>;
          // A success carries its own requestId, a problem only the one of the call.
          return { status: got.status, body: got.ok ? { ...rest, requestId } : rest };
        },
        value: (sql) => exclusive(db, async () => (await db.query<{ v: string }>(sql)).rows[0]!.v),
        ask: (actor, sql) =>
          exclusive(
            db,
            async () =>
              (await db.query<{ v: string }>("SELECT pg_temp.ask($1, $2) AS v", [actor, sql]))
                .rows[0]!.v,
          ),
      });
    } finally {
      await server.close();
      await settled(db);
    }
  } finally {
    await db.close();
  }
}

/** Ana writes in doc-a. */
const write = ({ value }: Pick<World, "value">) =>
  value(`SELECT pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0,
    repeat('a', 64), repeat('d', 64), repeat('b', 64)) AS v`);

/** `actor` submits the written doc-a; answers with the submission request. */
async function record({ value, ask }: Pick<World, "value" | "ask">, actor: string) {
  expect(await ask(actor, "SELECT outcome FROM app.request_submission('doc-a', 1)")).toBe(
    "requested",
  );
  const submission = await value(
    "SELECT id::text AS v FROM evidence.submission_request WHERE document_id = 'doc-a'",
  );
  const artifact = await value("SELECT pg_temp.h('d') AS v");
  expect(
    await ask(
      actor,
      `SELECT outcome FROM app.record_submission('${submission}'::uuid, '${artifact}')`,
    ),
  ).toBe("recorded");
  return submission;
}

it("trashes and restores the student's own draft, and nobody else's", async () => {
  await world(async ({ call, value }) => {
    const trash = (actor: string, id: string) =>
      call(actor, "POST", `${STUDENT}/works/${id}/trash`);
    const restore = (actor: string, id: string) =>
      call(actor, "POST", `${STUDENT}/works/${id}/restore`);

    expect((await trash(NOBODY, "doc-a")).status).toBe(401);
    expect((await call(NOBODY, "GET", `${STUDENT}/trash`)).status).toBe(401);
    expect((await call(ANA, "GET", `${STUDENT}/trash`)).body.drafts).toEqual([]);

    // Someone else's work (also of another institution) and a missing one.
    const missing = await trash(DORA, "doc-x");
    expect(missing.status).toBe(404);
    for (const actor of [DORA, VESNA, IVA, LEA])
      expect(await trash(actor, "doc-a")).toEqual(missing);
    expect(await trash(ANA, "doc-b")).toEqual(missing);
    expect(await value("SELECT count(*)::text AS v FROM evidence.draft_trash")).toBe("0");

    expect((await restore(ANA, "doc-a")).status).toBe(409);
    const first = await trash(ANA, "doc-a");
    expect(first).toMatchObject({ status: 200, body: { outcome: "trashed" } });
    expect(await trash(ANA, "doc-a")).toMatchObject({
      status: 200,
      body: { outcome: "already_trashed", purgeAfter: first.body.purgeAfter },
    });
    expect((await call(ANA, "GET", `${STUDENT}/trash`)).body.drafts).toEqual([
      { documentId: "doc-a", trashedAt: expect.any(String), purgeAfter: first.body.purgeAfter },
    ]);
    expect((await call(DORA, "GET", `${STUDENT}/trash`)).body.drafts).toEqual([]);
    expect(await restore(DORA, "doc-a")).toEqual(missing);

    expect(await restore(ANA, "doc-a")).toMatchObject({
      status: 200,
      body: { outcome: "restored" },
    });
    expect((await call(ANA, "GET", `${STUDENT}/trash`)).body.drafts).toEqual([]);

    // A draft is not asked to be deleted: that is what the trash is for.
    const asked = await call(ANA, "POST", `${STUDENT}/works/doc-a/deletion-requests`, {
      reason: "Pogrešan rad",
    });
    expect(asked.status).toBe(409);
  });
}, 120_000);

it("requests, decides once and lists the deletion of a submitted work, erasing nothing", async () => {
  await world(async ({ call, value, ask }) => {
    await write({ value });
    const submission = await record({ value, ask }, "ana");

    const works = `${STUDENT}/works/doc-a`;
    const request = (actor: string, reason = "Predala sam pogrešan rad") =>
      call(actor, "POST", `${works}/deletion-requests`, { reason });
    const decide = (actor: string, id: unknown, what: "approve" | "reject") =>
      call(actor, "POST", `${ADMIN}/${String(id)}/${what}`);

    expect((await call(ANA, "POST", `${works}/trash`)).status).toBe(409);
    expect((await request(ANA, "   ")).status).toBe(422);
    const missing = await call(ANA, "POST", `${STUDENT}/works/doc-x/deletion-requests`, {
      reason: "Pogrešan rad",
    });
    expect(missing.status).toBe(404);
    for (const actor of [DORA, VESNA, IVA, LEA]) expect(await request(actor)).toEqual(missing);

    const first = await request(ANA);
    expect(first).toMatchObject({ status: 200, body: { outcome: "requested" } });
    const id = first.body.requestId;
    expect(await request(ANA)).toMatchObject({
      status: 200,
      body: { outcome: "already_pending", requestId: id },
    });
    expect((await call(DORA, "GET", `${STUDENT}/deletion-requests`)).body.requests).toEqual([]);

    // Only an administrator of the same institution sees and decides it.
    expect((await call(NOBODY, "GET", ADMIN)).status).toBe(401);
    for (const actor of [ANA, VESNA]) {
      expect((await call(actor, "GET", ADMIN)).status).toBe(403);
      expect((await decide(actor, id, "approve")).status).toBe(403);
    }
    expect((await call(LEA, "GET", ADMIN)).body.requests).toEqual([]);
    const unknown = await decide(LEA, "00000000-0000-4000-8000-0000000000ff", "approve");
    expect(unknown.status).toBe(404);
    expect(await decide(LEA, id, "approve")).toEqual(unknown);
    expect(await decide(LEA, id, "reject")).toEqual(unknown);
    expect((await call(IVA, "GET", ADMIN)).body.requests).toEqual([
      {
        requestId: id,
        documentId: "doc-a",
        requesterId: await value("SELECT pg_temp.id('ana')::text AS v"),
        reason: "Predala sam pogrešan rad",
        createdAt: expect.any(String),
      },
    ]);

    expect(await decide(IVA, id, "reject")).toMatchObject({
      status: 200,
      body: { outcome: "rejected" },
    });
    expect((await decide(IVA, id, "approve")).status).toBe(409);
    expect((await call(IVA, "GET", ADMIN)).body.requests).toEqual([]);

    // A refused request does not close the way to a new one.
    const second = await request(ANA, "Rad sadrži tuđi prilog");
    expect(second).toMatchObject({ status: 200, body: { outcome: "requested" } });
    expect(await decide(IVA, second.body.requestId, "approve")).toMatchObject({
      status: 200,
      body: { outcome: "approved" },
    });
    expect(await request(ANA)).toMatchObject({
      status: 200,
      body: { outcome: "already_approved", requestId: second.body.requestId },
    });
    const own = (await call(ANA, "GET", `${STUDENT}/deletion-requests`)).body.requests;
    expect(own).toHaveLength(2);
    expect(own).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          requestId: id,
          state: "rejected",
          decidedAt: expect.any(String),
        }),
        expect.objectContaining({
          requestId: second.body.requestId,
          state: "approved",
          decidedAt: expect.any(String),
        }),
      ]),
    );

    // The approval is a decision and a trail: the submission is still there.
    expect(
      await value(
        `SELECT count(*)::text AS v FROM evidence.submission_request WHERE id = '${submission}'`,
      ),
    ).toBe("1");
  });
}, 120_000);

it("takes a draft out of the trash when it is submitted", async () => {
  await world(async ({ call, value, ask }) => {
    const works = `${STUDENT}/works/doc-a`;
    expect((await call(ANA, "POST", `${works}/trash`)).status).toBe(200);
    await write({ value });
    await record({ value, ask }, "ana");

    expect((await call(ANA, "GET", `${STUDENT}/trash`)).body.drafts).toEqual([]);
    expect((await call(ANA, "POST", `${works}/restore`)).status).toBe(409);
    expect((await call(ANA, "POST", `${works}/trash`)).status).toBe(409);
    expect(
      await value("SELECT count(*)::text AS v FROM evidence.draft_trash WHERE restored_at IS NULL"),
    ).toBe("0");
  });
}, 120_000);

it("answers for a team's work as for a missing one, also to who opened it first and left", async () => {
  await world(async ({ call, value, ask }) => {
    const reason = { reason: "Pogrešan rad" };
    const every = async (actor: string, id: string) => [
      await call(actor, "POST", `${STUDENT}/works/${id}/trash`),
      await call(actor, "POST", `${STUDENT}/works/${id}/restore`),
      await call(actor, "POST", `${STUDENT}/works/${id}/deletion-requests`, reason),
    ];
    const missing = await every(ANA, "doc-x");
    expect(missing.map(({ status }) => status)).toEqual([404, 404, 404]);

    await value(`INSERT INTO institution.notice_acknowledgment
        (assignment_id, version_no, student_id, institution_id)
      VALUES (pg_temp.id('z1'), 2, pg_temp.id('dora'), pg_temp.id('fak_a')) RETURNING '' AS v`);
    await value(`INSERT INTO institution.assignment_team_setting
        (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
      VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 3, 'student_choice', 'shared_document',
        pg_temp.id('vesna')) RETURNING '' AS v`);
    const z1 = await value("SELECT pg_temp.id('z1')::text AS v");
    const team = (actor: string, action: string, id = "NULL") =>
      ask(actor, `SELECT 1 FROM app.team_action('${z1}', '${action}', ${id})`);
    expect(await team("ana", "create")).toBe("1");
    const id =
      await value(`SELECT team_id::text AS v FROM institution.work_team_members_now('${z1}')
      WHERE student_id = pg_temp.id('ana')`);
    expect(await team("dora", "join", `'${id}'`)).toBe("1");
    expect(await ask("ana", `SELECT outcome FROM app.open_student_work('${z1}', false)`)).toBe(
      "opened",
    );
    for (const actor of [ANA, DORA]) expect(await every(actor, "doc-a")).toEqual(missing);

    await write({ value });
    expect(await team("ana", "leave")).toBe("1");
    await record({ value, ask }, "dora");
    for (const actor of [ANA, DORA]) expect(await every(actor, "doc-a")).toEqual(missing);

    // A request made before this rule is shown to nobody and decided by nobody.
    const old = await value(`INSERT INTO evidence.work_deletion_request
        (institution_id, document_id, requester_id, reason)
      VALUES (pg_temp.id('fak_a'), 'doc-a', pg_temp.id('ana'), 'Izmišljen razlog')
      RETURNING id::text AS v`);
    expect((await call(ANA, "GET", `${STUDENT}/deletion-requests`)).body.requests).toEqual([]);
    expect((await call(IVA, "GET", ADMIN)).body.requests).toEqual([]);
    for (const what of ["approve", "reject"]) {
      const unknown = await call(
        IVA,
        "POST",
        `${ADMIN}/00000000-0000-4000-8000-0000000000ff/${what}`,
      );
      expect(unknown.status).toBe(404);
      expect(await call(IVA, "POST", `${ADMIN}/${old}/${what}`)).toEqual(unknown);
    }
    expect(await value("SELECT state AS v FROM evidence.work_deletion_request")).toBe("pending");
  });
}, 120_000);
