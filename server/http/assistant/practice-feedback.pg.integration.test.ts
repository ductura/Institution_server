// FUN-ASISTENT-POVRATNA-SRV (Daniel 29. 11. 2026., FUN2-P4 to P7): the route
// student.practice-feedback.post as the real caller of the real RPCs of
// migration 20261221150000 on PostgreSQL, through the synthetic adapter
// (never a real provider). The fixture institution of db/main/tests: Ana and
// Dora students of K1, Vesna its teacher, Marko teacher of K2, Tomo a student
// of K3 at fak-b. P1 is an invented practice assignment of K1, Z1 a regular
// one. One rollback-only transaction; every person and text is invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import {
  createAssistantRequests,
  createPracticeFeedbackPort,
  type WithActor,
} from "../../database/index.ts";
import { createSyntheticAssistant } from "../../external/assistant/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import {
  createPracticeFeedbackRoutes,
  parseAssistantProviderConfig,
  practiceNoticeFrom,
} from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const institution = readFileSync(new URL("institution.inc", FIXTURES), "utf8");
const ORIGIN = "https://ductura.example.invalid";
const ANA = "D".repeat(43);
const DORA = "E".repeat(43);
const VESNA = "A".repeat(43);
const MARKO = "B".repeat(43);
const TOMO = "J".repeat(43);
const P1 = "00000000-0000-4000-8000-0000000303e1";
const P4 = "00000000-0000-4000-8000-0000000303e4";
const ANSWER = "Izmišljena povratna informacija: teza je jasna, drugoj rečenici treba primjer.";

it("records feedback on a practice assignment only while its teacher keeps it on", async () => {
  const db = await createTestDatabase("main", { authority: true });
  const servers: Awaited<ReturnType<typeof startServer>>[] = [];
  try {
    await db.exec(institution);
    // P1 in K1 (partially allowed, no listed purpose), P4 in K3 of fak-b.
    await db.exec(`
      INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by, is_practice)
      SELECT a.id::uuid, c.id, c.institution_id, 1, pg_temp.id(a.teacher), true
      FROM (VALUES ('${P1}', 'k1', 'vesna'), ('${P4}', 'k3', 'petra')) AS a (id, course, teacher)
      JOIN institution.course c ON c.id = pg_temp.id(a.course);
      INSERT INTO institution.assignment_version (
        assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
        evidence_profile, import_allowed, created_by
      )
      SELECT v.id::uuid, 1, 'Izmišljena vježba', 'Upute za izmišljenu vježbu.', 'essay', now(),
             now() + interval '30 days', v.ai_policy, '{}', 'basic', true, pg_temp.id(v.teacher)
      FROM (VALUES ('${P1}', 'partially_allowed', 'vesna'), ('${P4}', 'encouraged', 'petra'))
        AS v (id, ai_policy, teacher);
    `);
    const id = async (name: string) =>
      (await db.query<{ id: string }>("SELECT pg_temp.id($1)::text AS id", [name])).rows[0]!.id;
    const z1 = await id("z1");
    expect(
      (
        await db.query<{ v: string }>(
          "SELECT pg_temp.ask('iva', 'SELECT outcome FROM assistant.publish_cost_config(0, 30, 30, 7)') AS v",
        )
      ).rows[0]!.v,
    ).toBe("published");
    await db.exec(
      "SELECT assistant.publish_cost_cap(pg_temp.id('fak_a'), 1, 100, 'day', 'Zahtjev 1/2026')",
    );
    await db.exec("SELECT assistant.publish_cost_cap(NULL, 0, 1000000, 'month', 'Zahtjev 2/2026')");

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
    const config = parseAssistantProviderConfig({
      configVersion: "test-1",
      provider: {
        providerId: "provider-test-a",
        modelId: "model-test-1",
        headquarters: "HR",
        modelDeveloperHeadquarters: "HR",
        processingCountries: ["HR"],
      },
    });
    if (!config.ok) throw new Error("test configuration not loaded");
    const port = createSyntheticAssistant({ branch: "success", actualMicro: 5n, text: ANSWER });
    const serve = async (withProvider: boolean) => {
      const running = await startServer({
        host: "127.0.0.1",
        port: 0,
        databases: createDatabases(),
        layers: createLayers({ expectedOrigin: ORIGIN }),
        routes: createPracticeFeedbackRoutes({
          requests: createAssistantRequests(withActor),
          practice: createPracticeFeedbackPort(withActor),
          notice: practiceNoticeFrom(withActor),
          provider: withProvider ? { config: config.config, port } : null,
        }),
      });
      servers.push(running);
      return `http://127.0.0.1:${running.port}`;
    };
    const base = await serve(true);
    const ask = async (token: string, assignment: string, n: number, root = base) => {
      const got = await fetch(
        `${root}/api/v1/student/assignments/${assignment}/practice-feedback`,
        {
          method: "POST",
          headers: {
            origin: ORIGIN,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            cookie: `__Host-ductus_session=${token}`,
            "idempotency-key": `00000000-0000-4000-8000-000000303${String(n).padStart(3, "0")}`,
          },
          body: JSON.stringify({ paragraph: "Izmišljeni odlomak vježbe o mlinovima." }),
        },
      );
      const body = (await got.json()) as Record<string, unknown>;
      return { status: got.status, body };
    };
    const recorded = async () =>
      (
        await db.query<{ v: string }>(
          `SELECT coalesce(string_agg(state || '|' || coalesce(reason, '-'), ',' ORDER BY requested_at, idempotency_key), 'none') AS v
             FROM assistant.request WHERE purpose_key = 'practice_feedback'`,
        )
      ).rows[0]!.v;
    const switchFor = async (token: string, assignment: string, on: boolean) => {
      await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
      await db.exec("SET LOCAL ROLE ductus_app");
      try {
        return (
          await db.query<{ enabled: boolean }>(
            "SELECT enabled FROM app.assignment_practice_feedback_switch($1::uuid, $2)",
            [assignment, on],
          )
        ).rows[0]!.enabled;
      } finally {
        await db.exec("RESET ROLE");
      }
    };

    // Off by default (P4): 409, nothing recorded, no call.
    expect(await ask(ANA, P1, 1)).toMatchObject({
      status: 409,
      body: { code: "practice_feedback_off" },
    });
    // Z1 is not a practice assignment (P5): 409 as well.
    expect(await ask(ANA, z1, 2)).toMatchObject({
      status: 409,
      body: { code: "practice_feedback_off" },
    });
    // Strangers: Marko (another course), Tomo (another institution), an unknown id: 404.
    for (const [token, assignment] of [
      [MARKO, P1],
      [TOMO, P1],
      [VESNA, P1],
      [ANA, P4],
      [ANA, "00000000-0000-4000-8000-00000000dead"],
    ] as const) {
      expect(await ask(token, assignment, 3)).toMatchObject({
        status: 404,
        body: { code: "not_found" },
      });
    }
    expect(await recorded()).toBe("none");

    // Vesna switches it on: Ana gets one paragraph of feedback, recorded (P7).
    expect(await switchFor(VESNA, P1, true)).toBe(true);
    const done = await ask(ANA, P1, 4);
    expect(done).toMatchObject({
      status: 200,
      body: { outcome: "completed", response: { text: ANSWER } },
    });
    expect(await recorded()).toBe("completed|-");
    const row = (
      await db.query<{ v: string }>(
        `SELECT r.purpose_catalog_version || ':' || l.state || ':' || l.actual_micro AS v
           FROM assistant.request r JOIN assistant.cost_ledger l ON l.request_id = r.id
          WHERE r.id = $1`,
        [done.body["requestId"]],
      )
    ).rows[0]!.v;
    expect(row).toBe("1:settled:5");
    // The paragraph and the response are the student's conversation, as for every request.
    const messages = (
      await db.query<{ role: string; content: string }>(
        `SELECT m.role, m.content FROM assistant.message m
          WHERE m.conversation_id = $1 ORDER BY m.seq`,
        [done.body["conversationId"]],
      )
    ).rows;
    expect(messages).toEqual([
      { role: "student_paragraph", content: "Izmišljeni odlomak vježbe o mlinovima." },
      { role: "provider_response", content: ANSWER },
    ]);
    // The same key: the same answer, no second call.
    expect(await ask(ANA, P1, 4)).toEqual(done);
    expect(port.calls).toHaveLength(1);
    expect(port.calls[0]!.purposeKey).toBe("practice_feedback");
    // Tomo, a student of P4 where it is off, still cannot ask.
    expect(await ask(TOMO, P4, 5)).toMatchObject({ status: 409 });

    // Without a provider (no key): 503 ai_disabled after the relation, nothing recorded.
    const off = await serve(false);
    expect(await ask(DORA, P1, 6, off)).toMatchObject({
      status: 503,
      body: { code: "ai_disabled" },
    });
    expect(await ask(MARKO, P1, 7, off)).toMatchObject({ status: 404 });

    // Switched off again: the next request is refused.
    expect(await switchFor(VESNA, P1, false)).toBe(false);
    expect(await ask(DORA, P1, 8)).toMatchObject({
      status: 409,
      body: { code: "practice_feedback_off" },
    });
    expect(await recorded()).toBe("completed|-");
    expect(port.calls).toHaveLength(1);
  } finally {
    for (const running of servers) await running.close();
    await db.close();
  }
});
