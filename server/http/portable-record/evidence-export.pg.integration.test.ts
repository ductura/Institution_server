// NF-S-EVID-IZVOZ-SRV over the real tables and their RLS: the owner of the
// work gets a checked export; a segment whose receipt still waits for its
// signature is not in it (the last confirmed revision); the teacher of the
// course, another student and another institution get the same 404 as an
// unknown work (C-23); no session is 401. Invented data only
// (db/main/tests/fixtures).
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { NOTICE } from "../../../test-support/evidence-export/index.ts";
import { unzipStored } from "../../../test-support/portable-record/index.ts";
import { createTestDatabase } from "../../../test-support/database/index.ts";
import {
  createEvidenceExportReader,
  createEventDisputes,
  createSubmittedUnderReader,
  type WithActor,
} from "../../database/index.ts";
import { verifyEvidenceExport } from "../../evidence/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createEvidenceExportRouteFor } from "./evidence-export.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const DOCUMENT = "doc-a";
const STUDENT = "D".repeat(43);
const TEACHER = "A".repeat(43);
const OTHER_STUDENT = "E".repeat(43);
const OTHER_TENANT = "I".repeat(43);

it("gives the owner the confirmed record only, and everyone else the 404 of a missing work", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let close: (() => Promise<void>) | undefined;
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    await db.exec(
      readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
        /^\\ir institution\.inc\r?\n/mu,
        "",
      ),
    );
    // One segment accepted (reserved) for the owner; its receipt waits for its signature.
    const committed = await db.query<{ outcome: string }>(
      `SELECT pg_temp.call('ana', 'pkg-a', 'request-izvoz-1', pg_temp.descriptor(),
         0, repeat('a',64), repeat('d',64), repeat('b',64)) AS outcome`,
    );
    expect(committed.rows[0]?.outcome).toBe("reserved");
    const withActor: WithActor = async (token, run) => {
      await db.query("SELECT set_config('app.session_token', $1, true)", [token ?? ""]);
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
    const pending = await withActor(STUDENT, async (tx) =>
      tx.query<{ status: string }>(
        "SELECT r.status FROM evidence.receipt r JOIN evidence.segment s ON s.id = r.segment_id WHERE s.document_id = $1",
        [DOCUMENT],
      ),
    );
    expect(pending.rows).toEqual([{ status: "pending_signature" }]);
    const running = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: [
        createEvidenceExportRouteFor(
          { withActor },
          // Nothing is read from storage: the only segment is not confirmed yet.
          { payloads: { readImmutable: async () => ({ status: "not_found" }) } },
          NOTICE.serverVersion,
        ),
      ],
    });
    close = () => running.close();
    const get = (token: string | null, work = DOCUMENT) =>
      fetch(`http://127.0.0.1:${running.port}/api/v1/student/works/${work}/evidence-export`, {
        headers: token === null ? {} : { cookie: `__Host-ductus_session=${token}` },
      });

    const eventId = "pastes/0";
    const text = "Ogledni prigovor na lijepljenje.";
    const added = await createEventDisputes(withActor).addToWork(STUDENT, DOCUMENT, {
      kind: "dispute",
      eventId,
      text,
    });
    if (added.status !== "added") throw new Error("expected a stored dispute");
    const own = await get(STUDENT);
    expect(own.status).toBe(200);
    const files = unzipStored(new Uint8Array(await own.arrayBuffer()));
    const record = added.record;
    expect(JSON.parse(new TextDecoder().decode(files.get("prigovori.json")))).toEqual({
      format: "ductura.event-disputes.v1",
      records: [
        {
          id: record.id,
          kind: "dispute",
          eventId,
          text,
          createdAt: record.createdAt.slice(0, 16) + ":00.000Z",
        },
      ],
    });
    expect(await verifyEvidenceExport(files)).toMatchObject({
      ok: true,
      documentId: DOCUMENT,
      head: null,
      segments: 0,
    });

    for (const token of [TEACHER, OTHER_STUDENT, OTHER_TENANT]) {
      const answer = await get(token);
      expect(answer.status).toBe(404);
      expect(await answer.json()).toMatchObject({ code: "not_found" });
    }
    expect((await get(STUDENT, "doc-nema")).status).toBe(404);
    expect((await get(null)).status).toBe(401);
  } finally {
    await close?.();
    await db.close();
  }
});

/** Every node of an EXPLAIN (FORMAT JSON) plan that reads `relation`. */
type PlanNode = {
  readonly "Relation Name"?: string;
  readonly "Index Name"?: string;
  readonly "Index Cond"?: string;
  readonly "Actual Loops": number;
  readonly "Rows Removed by Filter"?: number;
} & { readonly [key in "Plans"]?: readonly PlanNode[] };
const readsOf = (node: PlanNode, relation: string): PlanNode[] => [
  ...(node["Relation Name"] === relation ? [node] : []),
  ...(node.Plans ?? []).flatMap((child) => readsOf(child, relation)),
];

it("reads the receipts of a long work by segment, not all of them for each segment", async () => {
  const SEGMENTS = 2_000;
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    await db.exec(
      readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
        /^\\ir institution\.inc\r?\n/mu,
        "",
      ),
    );
    await db.query(
      `SELECT pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(),
         0, repeat('a',64), repeat('d',64), repeat('b',64))`,
    );
    // A long invented work: the accepted segment and its receipt, repeated. Every
    // segment has a pending receipt and two signed ones, the later one written first.
    await db.exec(`
      ALTER TABLE evidence.segment DISABLE TRIGGER USER;
      ALTER TABLE evidence.receipt DISABLE TRIGGER USER;
      INSERT INTO evidence.segment
        SELECT (jsonb_populate_record(s, jsonb_build_object(
                  'id', 'long-' || n, 'sequence_from', n, 'sequence_to', n,
                  'event_count', 1))).*
          FROM evidence.segment s, generate_series(2, ${SEGMENTS}) n
         WHERE s.evidence_package_id = 'pkg-a';
      INSERT INTO evidence.receipt
        SELECT (jsonb_populate_record(r, jsonb_build_object(
                  'id', gen_random_uuid(), 'segment_id', s.id,
                  'client_request_id', s.sequence_from || '-' || v.place,
                  'receipt_payload', s.sequence_from || '-' || v.place,
                  'status', v.status, 'key_id', v.key_id, 'signature', v.signature,
                  'created_at', r.created_at + v.place * interval '1 second'))).*
          FROM evidence.receipt r, evidence.segment s,
               (VALUES (0, 'pending_signature', NULL, NULL), (2, 'signed', 'key-a', '{}'::jsonb),
                       (1, 'signed', 'key-a', '{}'::jsonb)) AS v (place, status, key_id, signature)
         WHERE r.evidence_package_id = 'pkg-a' AND s.evidence_package_id = 'pkg-a';
      ALTER TABLE evidence.segment ENABLE TRIGGER USER;
      ALTER TABLE evidence.receipt ENABLE TRIGGER USER;
      ANALYZE evidence.segment;
      ANALYZE evidence.receipt;
    `);

    // The query of the export itself, planned and run as its role and under its row policies.
    let plan: PlanNode | undefined;
    let payloads: readonly unknown[] = [];
    const withActor: WithActor = async (token, run) => {
      await db.query("SELECT set_config('app.session_token', $1, true)", [token ?? ""]);
      await db.exec("SET LOCAL ROLE ductus_app");
      try {
        return await run({
          async query<Row>(sql: string, args?: readonly unknown[]) {
            const { rows } = await db.query<Row>(sql, [...(args ?? [])]);
            if (sql.includes("evidence.receipt")) {
              payloads = rows.map((row) => (row as { payload: unknown }).payload);
              const explained = await db.query<{ "QUERY PLAN": [Record<"Plan", PlanNode>] }>(
                `EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`,
                [...(args ?? [])],
              );
              plan = explained.rows[0]!["QUERY PLAN"][0].Plan;
            }
            return { rows, rowCount: rows.length };
          },
        });
      } finally {
        await db.exec("RESET ROLE");
      }
    };
    await createEvidenceExportReader(withActor)(STUDENT, DOCUMENT);
    // The earliest signed receipt of each segment, in chain order.
    expect(payloads).toEqual(Array.from({ length: SEGMENTS }, (_, at) => `${at + 1}-1`));
    const reads = readsOf(plan!, "receipt");
    expect(reads).toHaveLength(1);
    expect(reads[0]).toMatchObject({
      "Index Name": "evidence_receipt_segment_idx",
      "Actual Loops": SEGMENTS,
    });
    expect(reads[0]!["Index Cond"]).toContain("segment_id = s.id");
    expect(reads[0]!["Rows Removed by Filter"] ?? 0).toBeLessThanOrEqual(2);

    // The nightly chain read runs inside a function, so its rows are counted instead.
    const rowsRead = async () => {
      const { rows } = await db.query<{ read: number }>(
        `SELECT (seq_tup_read + idx_tup_fetch)::int AS read
           FROM pg_stat_xact_user_tables WHERE relid = 'evidence.receipt'::regclass`,
      );
      return rows[0]!.read;
    };
    const domain = await db.query<{ id: string }>(
      "SELECT evidence_domain_id::text AS id FROM evidence.package WHERE id = 'pkg-a'",
    );
    const before = await rowsRead();
    await db.exec("SET LOCAL ROLE ductus_worker");
    const chain = await db.query<{ payload: string }>(
      `SELECT receipt_payload AS payload FROM app.worker_package_signed_chain($1::uuid, 'pkg-a')
        ORDER BY chain_position`,
      [domain.rows[0]!.id],
    );
    await db.exec("RESET ROLE");
    expect(chain.rows.map((row) => row.payload)).toEqual(payloads);
    expect((await rowsRead()) - before).toBeLessThanOrEqual(3 * SEGMENTS);
  } finally {
    await db.close();
  }
});

it("lists what every submission of the owner's work was taken under, and to nobody else", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    for (const name of ["institution", "mentorship", "work-reach", "citation-style"]) {
      const sql = readFileSync(new URL(`${name}.inc`, FIXTURES), "utf8");
      await db.exec(sql.replace(/^\\ir .*\r?\n/gmu, ""));
    }
    await db.exec(`
      SELECT pg_temp.add_work('ana', 'fak_a', 'z1');
      SET LOCAL ROLE ductus_evidence;
      INSERT INTO evidence.package (id, institution_id, evidence_domain_id, document_id, project_id, principal_id,
                                    evidence_profile_id, max_payload_bytes)
      SELECT 'pkg-ana', d.institution_id, '00000000-0000-4000-8000-0000000000d1', d.id, d.project_id, d.principal_id,
             'standard-v1', 1048576
        FROM evidence.document d WHERE d.id = pg_temp.val('doc_ana');
      RESET ROLE;`);
    const work = (await db.query<{ id: string }>("SELECT pg_temp.val('doc_ana') AS id")).rows[0]!;
    const withActor: WithActor = async (token, run) => {
      await db.query("SELECT set_config('app.session_token', $1, true)", [token ?? ""]);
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
    const read = createSubmittedUnderReader(withActor);
    expect(await read(STUDENT, work.id)).toEqual({ status: "read", submissions: [] });

    const build = (api: string, components: string, release: string, print: string) =>
      db.query(
        `SELECT set_config('app.build_api_version', $1, true), set_config('app.build_components', $2, true),
                set_config('app.lekta_release', $3, true), set_config('app.print_version', $4, true)`,
        [api, components, release, print],
      );
    await build("1.479.0", "a".repeat(64), "0123456789ab", "2");
    await db.exec("SELECT pg_temp.submit('ana', 1, '5 hours'); SELECT pg_temp.withdraw('ana')");
    await build("", "", "ba9876543210", "x");
    await db.exec("SELECT pg_temp.submit('ana', 2, '3 hours')");
    const answer = await read(STUDENT, work.id);
    if (answer.status !== "read") throw new Error(answer.status);
    expect(answer.submissions).toEqual([
      {
        submissionId: expect.any(String) as string,
        apiVersion: "1.479.0",
        componentsSha256: "a".repeat(64),
        citationStyle: "fpzg",
        printVersion: 2,
        rules: null,
      },
      {
        submissionId: expect.any(String) as string,
        apiVersion: null,
        componentsSha256: null,
        citationStyle: "fpzg",
        printVersion: null,
        rules: { release: "ba9876543210", profileId: null },
      },
    ]);

    for (const token of [TEACHER, OTHER_STUDENT, OTHER_TENANT]) {
      expect(await read(token, work.id)).toEqual({ status: "not_listed" });
    }
    // Off the course: the evidence stays theirs, the submissions are refused, not called none.
    await db.exec(
      "UPDATE institution.course_member SET member_to = now() WHERE user_id = pg_temp.id('ana')",
    );
    expect(await read(STUDENT, work.id)).toEqual({ status: "not_listed" });
  } finally {
    await db.close();
  }
});
