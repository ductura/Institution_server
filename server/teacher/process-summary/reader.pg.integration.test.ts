import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { expect, it, vi } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import { buildV4Work } from "../../../test-support/v4-work/index.ts";
import { createMyAccessLogReader, type WithActor } from "../../database/index.ts";
import { canonicalizeJcs } from "../../domain/index.ts";
import {
  createDatabases,
  createLayers,
  createProcessSummaryDetailsRouteFor,
  startServer,
  type Running,
} from "../../http/index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const institution = readFileSync(new URL("institution.inc", FIXTURES), "utf8");
const evidence = readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
  /^\\ir institution\.inc\r?\n/mu,
  "",
);
const ORIGIN = "https://ductura.example.invalid";

it("enforces the course relationship and records only the allowed teacher opening in PostgreSQL", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let server: Running | undefined;
  try {
    await db.exec(institution);
    const work = await buildV4Work({ texts: ["Probni odlomak."] });
    const segment = JSON.parse(work.segments[0]!);
    const payload = canonicalizeJcs({ ...segment, documentId: "doc-a", segmentId: "segment-a-1" });
    const hash = createHash("sha256").update(payload).digest("hex");
    await db.query("SELECT set_config('app.summary_fixture_initial', $1, true)", [
      work.documents[0],
    ]);
    await db.exec(
      evidence.replaceAll(
        "pg_temp.h('a')",
        "pg_temp.sha(current_setting('app.summary_fixture_initial'))",
      ),
    );
    const commit = await db.query<{ outcome: string }>(
      `SELECT pg_temp.call('ana', 'pkg-a', 'summary-commit', pg_temp.descriptor(
                 p_hash => $3, p_session => $4, p_bytes => octet_length($5::text)),
               0, $1, $2, $3) AS outcome`,
      [work.documents[0], work.documents[1], hash, segment.sessionId, payload],
    );
    expect(commit.rows[0]?.outcome).toBe("reserved");
    const readImmutable = vi.fn(async () => ({
      status: "found" as const,
      bytes: Buffer.from(payload),
    }));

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
    server = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: [
        createProcessSummaryDetailsRouteFor({ withActor }, { payloads: { readImmutable } }, {}),
      ],
    });
    const url = `http://127.0.0.1:${server.port}/api/v1/process-summary/details`;
    const post = (actor: string, documentId = "doc-a") =>
      fetch(url, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
          cookie: `__Host-ductus_session=${actor.repeat(43)}`,
        },
        body: JSON.stringify({ documentId }),
      });
    const draft = await post("A");
    expect(draft.status).toBe(404);
    expect(await draft.json()).toMatchObject({ code: "not_found" });
    expect(readImmutable).not.toHaveBeenCalled();
    const logReader = createMyAccessLogReader(withActor);
    const before = await logReader.read("D".repeat(43), "doc-a");
    expect(before.ok && before.value.entries).toEqual([]);

    const request = await db.query<{ outcome: string }>(
      `SELECT pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$)
          AS outcome`,
    );
    expect(request.rows[0]?.outcome).toBe("requested");
    const submission = await db.query<{ outcome: string }>(
      `SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
                id, content_hash)) AS outcome
         FROM evidence.submission_request WHERE document_id = 'doc-a' AND revision = 1`,
    );
    expect(submission.rows[0]?.outcome).toBe("recorded");
    const owner = await post("D");
    const teacher = await post("A");
    expect([owner.status, teacher.status]).toEqual([200, 200]);
    const answer = await teacher.text();
    expect(answer).toBe(await owner.text());
    // VR-2b: the marks were read from this database (a failed read is null), and
    // the teacher's opening stays one process_summary row below, never a replay.
    expect(JSON.parse(answer)).toMatchObject({
      summary: { sessions: { count: 1 } },
      sessionRestores: [
        { from: segment.observedStartedAt, to: segment.observedEndedAt, restored: false },
      ],
    });
    expect(readImmutable).toHaveBeenLastCalledWith({
      institutionId: expect.any(String),
      evidencePackageId: "pkg-a",
      segmentHash: hash,
    });
    for (const response of [
      await post("B"),
      await post("C"),
      await post("E"),
      await post("I"),
      await post("A", "demo-missing"),
    ]) {
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ code: "not_found" });
    }
    const log = await logReader.read("D".repeat(43), "doc-a");
    expect(log.ok && log.value.entries.map(({ surface }) => surface)).toEqual(["process_summary"]);
  } finally {
    await server?.close();
    await db.close();
  }
});
