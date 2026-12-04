import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createFacultyExamTermV2RoutesFor } from "../faculty-exam-terms/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createFacultyExamTermProposalRoutesFor } from "./index.ts";

// SRV-ROK-PRIJEDLOZI acceptance over the live database roles. Fixture
// (institution.inc): Iva (C) administrator of fak-a, Vesna (A) teacher of K1;
// Lea (H) administrator of fak-b. The days and names follow a public faculty
// calendar (Ductus#2063 c.7396684518); every link, hash and person is invented.
const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const PDF = "https://fakultet.example.invalid/akademski-kalendar.pdf";
const PAGE = "https://fakultet.example.invalid/ispitni-rokovi";

const calendar = (endsOn = "2027-02-26") => ({
  schema: "ductura-local-calendar-proposal/1",
  timezone: "Europe/Zagreb",
  faculties: [{ key: "fak", name: "Izmišljeni fakultet", sourceUrl: PAGE }],
  terms: [
    {
      faculty: "fak",
      id: "fak-winter",
      name: "Zimski ispitni rok",
      startsOn: "2027-02-01",
      endsOn,
      kind: "regular",
      granularity: "period",
      sourceUrl: PDF,
    },
    {
      faculty: "fak",
      id: "fak-winter-written-1",
      name: "Zimski ispitni rok – pisani dio, 1. termin",
      startsOn: "2027-02-01",
      endsOn: "2027-02-05",
      kind: "regular",
      granularity: "written_window",
      parentId: "fak-winter",
      sourceUrl: PAGE,
    },
  ],
  facultyKey: "fak",
  tool: "alat-rok-skupljac/1",
  sources: [
    { url: PDF, sha256: "3b".repeat(32), fetchedAt: "2026-12-01T08:00:00.000Z" },
    { url: PAGE, sha256: "9e".repeat(32), fetchedAt: "2026-12-01T08:00:00.000Z" },
  ],
});

it("an administrator loads a document, confirms with one click and rejects; nobody else", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    const withActor: WithActor = async (token, run) => {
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
    };
    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: [
        ...createFacultyExamTermProposalRoutesFor({ withActor }),
        ...createFacultyExamTermV2RoutesFor({ withActor }),
      ],
    });
    try {
      const base = `http://127.0.0.1:${server.port}/api/v1/institution`;
      const cookie = (actor: string) => `__Host-ductus_session=${actor.repeat(43)}`;
      const writing = (actor: string) => ({
        origin: ORIGIN,
        "sec-fetch-site": "same-origin",
        cookie: cookie(actor),
      });
      const call = async (actor: string, path: string, body?: unknown) => {
        const response = await fetch(`${base}${path}`, {
          method: "POST",
          headers:
            body === undefined
              ? writing(actor)
              : { ...writing(actor), "content-type": "application/json" },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const text = await response.text();
        return {
          status: response.status,
          body: text === "" ? null : (JSON.parse(text) as unknown),
        };
      };
      const get = async (actor: string, path: string) => {
        const response = await fetch(`${base}${path}`, { headers: { cookie: cookie(actor) } });
        return {
          status: response.status,
          body: (await response.json()) as Record<string, unknown>,
        };
      };
      type Listed = { proposalId: string; name: string; parent: unknown };
      const pending = async (actor: string) =>
        ((await get(actor, "/faculty-exam-term-proposals")).body.proposals ?? []) as Listed[];

      // Only an administrator loads; a teacher is 403 and nothing is written.
      expect((await call("A", "/faculty-exam-term-proposals", calendar())).status).toBe(403);
      expect((await get("A", "/faculty-exam-term-proposals")).status).toBe(403);
      expect(await call("C", "/faculty-exam-term-proposals", calendar())).toEqual({
        status: 200,
        body: { added: 2, unchanged: 0, superseded: 0 },
      });
      expect(await call("C", "/faculty-exam-term-proposals", calendar())).toEqual({
        status: 200,
        body: { added: 0, unchanged: 2, superseded: 0 },
      });
      const [period, window] = await pending("C");
      expect(period?.name).toBe("Zimski ispitni rok");
      expect(window?.parent).toEqual({ name: "Zimski ispitni rok", startsOn: "2027-02-01" });
      expect(await pending("H")).toEqual([]);

      // Another institution's proposal is 404; a malformed id too.
      const confirmPath = (id: string) => `/faculty-exam-term-proposals/${id}/confirm`;
      expect((await call("H", confirmPath(period!.proposalId))).status).toBe(404);
      expect((await call("C", confirmPath("ne-postoji"))).status).toBe(404);
      // The role comes first: a teacher is 403 with a malformed id as with any other.
      expect((await call("A", confirmPath("ne-postoji"))).status).toBe(403);
      expect((await call("A", `/faculty-exam-term-proposals/ne-postoji/reject`)).status).toBe(403);

      // The window waits for its period; the period becomes a normal v2 term.
      expect((await call("C", confirmPath(window!.proposalId))).status).toBe(409);
      const confirmed = await call("C", confirmPath(period!.proposalId));
      expect(confirmed.status).toBe(200);
      const { termId } = confirmed.body as { termId: string };
      expect(await call("C", confirmPath(period!.proposalId))).toEqual(confirmed);
      const windowTerm = await call("C", confirmPath(window!.proposalId));
      expect(windowTerm.status).toBe(200);
      const terms = (await get("C", "/faculty-exam-terms-v2")).body.terms as {
        termId: string;
        parentTermId: string | null;
        endsOn: string;
      }[];
      expect(terms.map((term) => [term.endsOn, term.parentTermId])).toEqual([
        ["2027-02-26", null],
        ["2027-02-05", termId],
      ]);

      // A changed end is proposed again and never rewrites the confirmed term.
      expect(await call("C", "/faculty-exam-term-proposals", calendar("2027-02-27"))).toEqual({
        status: 200,
        body: { added: 1, unchanged: 1, superseded: 0 },
      });
      const [changed] = await pending("C");
      expect((await call("C", confirmPath(changed!.proposalId))).status).toBe(409);
      const rejectPath = `/faculty-exam-term-proposals/${changed!.proposalId}/reject`;
      expect(await call("C", rejectPath)).toEqual({ status: 204, body: null });
      expect(await call("C", rejectPath)).toEqual({ status: 204, body: null });
      expect(await pending("C")).toEqual([]);
      const after = (await get("C", "/faculty-exam-terms-v2")).body.terms as { endsOn: string }[];
      expect(after.map((term) => term.endsOn)).toEqual(["2027-02-26", "2027-02-05"]);

      // A window past the end of the standing period is 409, never 422 (review c.7398641278 #1).
      const longer = calendar("2027-03-05");
      longer.terms.push({
        faculty: "fak",
        id: "fak-winter-written-2",
        name: "Zimski ispitni rok – pisani dio, 2. termin",
        startsOn: "2027-03-01",
        endsOn: "2027-03-03",
        kind: "regular",
        granularity: "written_window",
        parentId: "fak-winter",
        sourceUrl: PAGE,
      });
      expect(await call("C", "/faculty-exam-term-proposals", longer)).toEqual({
        status: 200,
        body: { added: 2, unchanged: 1, superseded: 0 },
      });
      const late = (await pending("C")).find((proposal) => proposal.name.endsWith("2. termin"));
      expect((await call("C", confirmPath(late!.proposalId))).status).toBe(409);
      const still = (await get("C", "/faculty-exam-terms-v2")).body.terms as { endsOn: string }[];
      expect(still.map((term) => term.endsOn)).toEqual(["2027-02-26", "2027-02-05"]);
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
});
