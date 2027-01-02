// ARH-SRV-7 (docs/contracts/work-team-v1.md, "Zajednički dokument"): the
// receipt of a team's submission after the teacher switches teams off. The
// holder of the document keeps the state, the PDF with its confirmation code
// and the history, and is not offered a withdrawal; the other member then has
// no submission. Every person, id and signature is invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { receiptPdfHr } from "../../locales/index.ts";
import { createTestDatabase, exclusive } from "../../test-support/database/index.ts";
import {
  createMySubmissionConfirmationCodeReader,
  createMySubmissionStateReader,
  createSubmissionTitlesPort,
  createSubmissionWithdrawals,
  type WithActor,
} from "../database/index.ts";
import { renderReceiptPdf } from "../downloads/index.ts";
import { readStudentSubmission } from "../institution/index.ts";

import { createDatabases } from "./databases.ts";
import { createLayers } from "./pipeline.ts";
import { createReceiptPdfRoutesFor } from "./receipt-pdf.ts";
import { type Running, startServer } from "./start.ts";

const FIXTURES = new URL("../../db/main/tests/fixtures/", import.meta.url);
const institution = readFileSync(new URL("institution.inc", FIXTURES), "utf8");
const evidence = readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
  /^\\ir institution\.inc\r?\n/mu,
  "",
);
const Z1 = "00000000-0000-4000-8000-0000000000a1";
const ORIGIN = "https://demo-fakultet.invalid";

it("keeps the holder's receipt, with its code, when teams are switched off", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let server: Running | undefined;
  try {
    await db.exec(institution);
    await db.exec(evidence);
    await db.exec(`
      INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
      SELECT pg_temp.id(n.who), pg_temp.id('fak_a'), n.given, n.family
        FROM (VALUES ('ana', 'Ana', 'Horvat'), ('dora', 'Dora', 'Babić')) AS n (who, given, family);
      INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
      SELECT pg_temp.id('z1'), 2, pg_temp.id('dora'), pg_temp.id('fak_a')
       WHERE NOT EXISTS (SELECT 1 FROM institution.notice_acknowledgment
                          WHERE assignment_id = pg_temp.id('z1') AND version_no = 2 AND student_id = pg_temp.id('dora'));
      SET LOCAL ROLE ductus_identity;
      INSERT INTO institution.assignment_team_setting
        (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
      VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 3, 'student_choice', 'shared_document', pg_temp.id('vesna'));
      SET LOCAL ROLE ductus_evidence;
      INSERT INTO evidence.signing_key
        (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
      VALUES ('key-a', '1', '00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'receipt', 'Ed25519',
        'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('11', 32), 'hex'), 'base64'), '='), '+/', '-_'),
        date_trunc('minute', now()) - interval '1 day');
      RESET ROLE;
    `);
    const ask = async (actor: string, sql: string) =>
      (
        await db.query<{ answer: string | null }>("SELECT pg_temp.ask($1, $2) AS answer", [
          actor,
          sql,
        ])
      ).rows[0]?.answer;
    const one = async (sql: string) =>
      (await db.query<{ value: string }>(sql)).rows[0]?.value ?? "";

    expect(await ask("ana", "SELECT 'ok' FROM app.team_action({z1}, 'create', NULL)")).toBe("ok");
    const team = await one(
      "SELECT team_id::text AS value FROM institution.work_team_members_now(pg_temp.id('z1')) LIMIT 1",
    );
    expect(await ask("dora", `SELECT 'ok' FROM app.team_action({z1}, 'join', '${team}')`)).toBe(
      "ok",
    );
    expect(await ask("ana", "SELECT outcome FROM app.open_student_work({z1}, true)")).toBe(
      "opened",
    );
    expect(
      await one(`SELECT pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0,
        repeat('a', 64), repeat('d', 64), repeat('b', 64)) AS value`),
    ).toBe("reserved");
    expect(await ask("ana", "SELECT outcome FROM app.request_submission('doc-a', 1)")).toBe(
      "requested",
    );
    const request = await one(
      "SELECT id::text AS value FROM evidence.submission_request WHERE document_id = 'doc-a'",
    );
    expect(
      await ask(
        "ana",
        `SELECT outcome FROM app.record_submission('${request}'::uuid, pg_temp.h('d'))`,
      ),
    ).toBe("recorded");
    const submission = await one(
      "SELECT id::text AS value FROM evidence.submission WHERE assignment_id = pg_temp.id('z1')",
    );
    const issuance = await ask(
      "ana",
      `SELECT issuance_id::text FROM app.prepare_submission_receipt('${submission}'::uuid, 'key-a', '1')`,
    );
    await db.query("INSERT INTO ref VALUES ('issuance', $1)", [issuance]);
    expect(
      await ask(
        "ana",
        `SELECT outcome FROM app.attach_submission_receipt({issuance},
          (SELECT payload_digest_sha256 FROM evidence.submission_receipt_issuance WHERE id = {issuance}),
          jsonb_build_object('algorithm', 'Ed25519', 'keyId', 'key-a', 'keyVersion', '1',
            'signatureEncoding', 'raw', 'signatureBase64Url', repeat('A', 86)))`,
      ),
    ).toBe("attached");

    const { rows } = await db.query<{ name: string; token: string }>("SELECT name, token FROM tok");
    const tokens = new Map(rows.map(({ name, token }) => [name, token]));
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
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: createReceiptPdfRoutesFor({ withActor }, ORIGIN),
    });
    const pdf = async (actor: string) => {
      const response = await fetch(
        `http://127.0.0.1:${server!.port}/api/v1/student/assignments/${Z1}/submission/pdf`,
        { headers: { cookie: `__Host-ductus_session=${tokens.get(actor)}` } },
      );
      const body = (await response.json()) as { pdfBase64?: string };
      return { status: response.status, pdfBase64: body.pdfBase64 };
    };
    const codes = createMySubmissionConfirmationCodeReader(withActor);
    const history = async (actor: string) => {
      const read = await createSubmissionWithdrawals(withActor).studentHistory(
        tokens.get(actor)!,
        Z1,
      );
      return read.status === "read"
        ? [read.withdrawalAllowed, ...read.events.map(({ kind }) => kind)]
        : read.status;
    };

    // While the team works, both members download the same PDF with the code.
    const stored = await readStudentSubmission(
      createMySubmissionStateReader(withActor),
      tokens.get("ana")!,
      Z1,
    );
    if (stored.status !== 200 || stored.body.state !== "potvrdeno") throw new Error("no receipt");
    const code = await codes.read(tokens.get("ana")!, Z1);
    if (!code.ok || code.value === null) throw new Error("no bound code");
    const titles = await createSubmissionTitlesPort(withActor).titlesOf(
      tokens.get("ana")!,
      Z1,
      stored.body.receipt.payload.submissionId,
    );
    expect(titles?.assignmentTitle).toMatch(/./u);
    const withCode = {
      status: 200,
      pdfBase64: Buffer.from(
        await renderReceiptPdf(stored.body.receipt, ORIGIN, receiptPdfHr, code.value, null, titles),
      ).toString("base64"),
    };
    expect(await pdf("ana")).toEqual(withCode);
    expect(await pdf("dora")).toEqual(withCode);
    expect(await history("ana")).toEqual([true, "submission"]);

    expect(
      await ask(
        "vesna",
        "SELECT enabled::text FROM app.set_assignment_team_setting({z1}, false, 2, 3, 'student_choice', 'shared_document')",
      ),
    ).toBe("false");
    expect(await pdf("ana"), "the holder").toEqual(withCode);
    expect(await codes.read(tokens.get("ana")!, Z1)).toEqual(code);
    expect(await history("ana")).toEqual([false, "submission"]);
    expect(await pdf("dora"), "the other member").toEqual({ status: 404, pdfBase64: undefined });
    expect(await history("dora")).toEqual([true]);
  } finally {
    await server?.close();
    await db.close();
  }
});
