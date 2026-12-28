// ED-OGL-6-SRV: the message to the mentor over the real database. submitWork
// with a message writes the request and, with it, the message through
// app.request_submission(text, bigint, text) (20261225470000); a repeated click
// keeps the first message; a click without one writes none; a message the
// database refuses writes nothing. Past the request the reconstruction and
// the signed receipt are not under test here, so the readers only fail.
// Only the fixtures of db/main/tests (invented people, documents and texts).
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../test-support/database/index.ts";
import type { WithActor } from "../database/index.ts";
import { RECORDED_PRINT_VERSION } from "../domain/index.ts";

import { type SubmissionDependencies, submitWork } from "./submission.ts";

const FIXTURES = new URL("../../db/main/tests/fixtures/", import.meta.url);
const institution = readFileSync(new URL("institution.inc", FIXTURES), "utf8");
const evidence = readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
  /^\\ir institution\.inc\r?\n/mu,
  "",
);
const ANA = "D".repeat(43);
const MESSAGE = "Poštovana mentorice, šaljem izmišljenu konačnu verziju.";

let db: TestDatabase;

beforeEach(async () => {
  db = await createTestDatabase("main", { authority: true });
  await db.exec(institution);
  await db.exec(evidence);
  const committed = await db.query<{ outcome: string }>(`SELECT pg_temp.call('ana', 'pkg-a',
    'req-message', pg_temp.descriptor(), 0, repeat('a', 64), repeat('d', 64), repeat('b', 64)) AS outcome`);
  expect(committed.rows[0]?.outcome).toBe("reserved");
});
afterEach(async () => {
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
const deps = {
  withActor,
  payloads: {
    read: () => Promise.reject(new Error("not under test")),
  },
  signer: {
    current: () => Promise.reject(new Error("not under test")),
  },
} as unknown as SubmissionDependencies;

// Past the request only the rows matter here, so a throw there counts as past it.
const submit = (message?: string | null) =>
  submitWork(
    deps,
    ANA,
    message === undefined
      ? { documentId: "doc-a", revision: 1 }
      : { documentId: "doc-a", revision: 1, message },
  ).catch(() => ({ status: "past_request" }));

async function rows(): Promise<{ requests: number; messages: string[] }> {
  const requests = await db.query<{ n: string }>(
    "SELECT count(*)::text AS n FROM evidence.submission_request WHERE document_id = 'doc-a'",
  );
  const messages = await db.query<{ message: string }>(
    `SELECT m.message FROM evidence.submission_request_message m
       JOIN evidence.submission_request r ON r.id = m.request_id
      WHERE r.document_id = 'doc-a'`,
  );
  return {
    requests: Number(requests.rows[0]?.n),
    messages: messages.rows.map((row) => row.message),
  };
}

describe("the message to the mentor with the click", () => {
  it("is written with the request, bound to it and to Ana", async () => {
    expect((await submit(MESSAGE)).status).not.toBe("invalid");
    expect(await rows()).toEqual({ requests: 1, messages: [MESSAGE] });
    const { rows: bound } = await db.query<{ ok: boolean }>(
      `SELECT m.principal_id = r.principal_id AND m.institution_id = r.institution_id AS ok
         FROM evidence.submission_request_message m
         JOIN evidence.submission_request r ON r.id = m.request_id`,
    );
    expect(bound).toEqual([{ ok: true }]);
  });

  it("keeps the first message on a repeated click", async () => {
    await submit(MESSAGE);
    await submit("Druga izmišljena poruka.");
    await submit(null);
    expect(await rows()).toEqual({ requests: 1, messages: [MESSAGE] });
  });

  it("writes no message for a click without one, on either click", async () => {
    await submit(null);
    await submit();
    expect(await rows()).toEqual({ requests: 1, messages: [] });
  });

  it("writes nothing when the database refuses the message", async () => {
    expect(await submit("m".repeat(2001))).toEqual({ status: "invalid" });
    expect(await submit(" ")).toEqual({ status: "invalid" });
    expect(await submit("e\u0301")).toEqual({ status: "invalid" });
    expect(await rows()).toEqual({ requests: 0, messages: [] });
  });
});

// LEKTA-INACICA-ISPISA (DAN-1684, attack plan Ductus#2102, tests 1 and 4).
it("records with the click the version our printing has now, and a repeated click changes nothing", async () => {
  const recorded = async () =>
    (
      await db.query<{ v: number | null }>(
        "SELECT print_version AS v FROM evidence.submission_request WHERE document_id = 'doc-a'",
      )
    ).rows.map(({ v }) => v);
  await submit(null);
  expect(await recorded()).toEqual([RECORDED_PRINT_VERSION]);
  await submit();
  expect(await recorded()).toEqual([RECORDED_PRINT_VERSION]);
});

// R-189: the build named by the server is recorded with the click; without one nothing is.
it("records with the click the build of the server, and a later one changes nothing", async () => {
  const recorded = async () =>
    (
      await db.query<Record<string, string | null>>(
        `SELECT api_version AS "apiVersion", build_commit AS commit, components_sha256 AS "componentsSha256"
           FROM evidence.submission_request WHERE document_id = 'doc-a'`,
      )
    ).rows;
  const click = (apiVersion: string, commit: string | null) =>
    submitWork({ ...deps, build: { apiVersion, commit, componentsSha256: "a".repeat(64) } }, ANA, {
      documentId: "doc-a",
      revision: 1,
    }).catch(() => undefined);
  const first = { apiVersion: "1.480.0", commit: null, componentsSha256: "a".repeat(64) };
  await click("1.480.0", null);
  expect(await recorded()).toEqual([first]);
  await click("1.480.0", "0123456");
  expect(await recorded()).toEqual([first]);
});
