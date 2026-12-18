// SRV-IZVJESCA-CSV-SAMO-ADMIN (owner 13. 12. 2026.: the CSV reports of an
// institution are for the administrator alone) on a real database: every
// report and export route of the institution, mounted as server/server.ts
// mounts them (institution.reports-export.get with its three reports,
// institution.thesis-report.get and institution.thesis-report-csv.get, and
// SRV-IZVJESCA-USTANOVE-DODATAK's institution.thesis-report-filtered.get,
// institution.thesis-report-filtered-csv.get and
// institution.thesis-report-totals-csv.get).
// Only a confirmed administrator of the own institution gets a file or a
// report; a teacher, a student, an account with a role nobody confirmed, an
// unconfirmed and a revoked administrator get 403 whatever they ask, without a
// session 401, and a refusal records nothing. The database matrix is in
// db/main/tests/366-institution-reports-admin-only.sql. Persons of
// fixtures/institution.inc: Iva administrator of fak-a, Vesna and Marko
// teachers, Ana, Dora and Boris students, Nina with a teacher role nobody
// confirmed, Lea administrator of fak-b, Petra teacher and Tomo student of
// fak-b. All names and numbers are invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";

import { createDatabases, createLayers, startServer } from "../index.ts";
import { createThesisOverviewRoutesFor } from "../thesis-overview/index.ts";
import { createInstitutionReportsRouteFor } from "./index.ts";

const institution = readFileSync(
  new URL("../../../db/main/tests/fixtures/institution.inc", import.meta.url),
  "utf8",
);
// Session tokens of the fixture: one letter per person, in the order of their
// ids; X and Y are Ana's expired and closed sessions, Z matches no session.
const TOKENS = {
  vesna: "A",
  marko: "B",
  iva: "C",
  ana: "D",
  dora: "E",
  boris: "F",
  nina: "G",
  lea: "H",
  petra: "I",
  tomo: "J",
} as const;
const NO_SESSION = { expired: "X", closed: "Y", unknown: "Z" } as const;
const ADMINS = ["iva", "lea"] as const;
const OTHERS = ["vesna", "marko", "ana", "dora", "boris", "nina", "petra", "tomo"] as const;

const EXPORT = "/api/v1/institution/reports/export";
const THESIS = "/api/v1/institution/thesis-overview/report";
/** Every report and export route of the institution, with a good query. */
const ROUTES = [
  `${EXPORT}?report=activity&format=csv`,
  `${EXPORT}?report=totals&format=csv`,
  `${EXPORT}?report=mentor-workload&format=csv`,
  THESIS,
  `${THESIS}/csv`,
  // SRV-IZVJESCA-USTANOVE-DODATAK: the report by study programme, and its totals.
  `${THESIS}/filtered?studyProgramme=graduate`,
  `${THESIS}/filtered/csv?studyProgramme=integrated`,
  `${THESIS}/totals/csv?studyProgramme=unknown`,
] as const;
/** The same routes with a query outside the contract. */
const BAD = [
  `${EXPORT}?report=names&format=csv`,
  `${EXPORT}?report=activity&format=xlsx`,
  `${EXPORT}?report=totals&format=csv&course=k1`,
  `${THESIS}?academicYear=2026/2028`,
  `${THESIS}/csv?academicYear=x`,
  `${THESIS}/filtered?studyProgramme=doctoral`,
  `${THESIS}/filtered/csv?week=2026-W01`,
  `${THESIS}/totals/csv?studyProgramme=all`,
] as const;

it("every report of the institution is for its confirmed administrator alone", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(institution);
    await db.exec("UPDATE identity.user_account SET created_at = now() - interval '400 days'");
    const withActor: WithActor = (token, run) =>
      exclusive(db, async () => {
        await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
        await db.exec("SET LOCAL ROLE ductus_app");
        try {
          return await run({
            async query<Row>(text: string, values?: readonly unknown[]) {
              const { rows: found } = await db.query<Row>(text, [...(values ?? [])]);
              return { rows: found, rowCount: found.length };
            },
          });
        } finally {
          await db.exec("RESET ROLE");
        }
      });
    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
      databases: createDatabases(),
      routes: [
        createInstitutionReportsRouteFor({ withActor }),
        ...createThesisOverviewRoutesFor({ withActor }),
      ],
    });
    try {
      const get = async (letter: string | null, path: string) => {
        const got = await fetch(`http://127.0.0.1:${server.port}${path}`, {
          headers: letter === null ? {} : { cookie: `__Host-ductus_session=${letter.repeat(43)}` },
        });
        return {
          status: got.status,
          type: got.headers.get("content-type") ?? "",
          text: await got.text(),
        };
      };
      const records = async () =>
        (
          await db.query<{ line: string }>(
            `SELECT p.name || ' ' || e.report AS line
               FROM audit.institution_report_export e JOIN person p ON p.id = e.exported_by
              ORDER BY e.exported_at, e.id`,
          )
        ).rows.map((row) => row.line);
      const refused = async (letter: string | null, status: number, path: string) => {
        const got = await get(letter, path);
        expect(got.status, `${letter} ${path}`).toBe(status);
        expect(got.type, `${letter} ${path}`).toContain("application/json");
        expect(got.text, `${letter} ${path}`).not.toMatch(
          /week;|dimension;|"rows"|"academicYear"/u,
        );
      };

      // Every other account of either institution: 403 on every route, with a good or a bad query.
      for (const name of OTHERS) {
        for (const path of [...ROUTES, ...BAD]) await refused(TOKENS[name], 403, path);
      }
      // No session: 401 on every route.
      for (const letter of [null, ...Object.values(NO_SESSION)]) {
        for (const path of [...ROUTES, ...BAD]) await refused(letter, 401, path);
      }
      expect(await records()).toEqual([]);

      // Each administrator: every report of the own institution; a bad query is 422.
      for (const name of ADMINS) {
        for (const path of ROUTES) {
          const got = await get(TOKENS[name], path);
          expect(got.status, `${name} ${path}`).toBe(200);
          expect(got.type, `${name} ${path}`).toContain(
            path === THESIS || path.includes("/filtered?") ? "application/json" : "text/csv",
          );
        }
        for (const path of BAD) await refused(TOKENS[name], 422, path);
      }
      const exports = ["activity", "totals", "mentor-workload"];
      expect(await records()).toEqual(ADMINS.flatMap((name) => exports.map((r) => `${name} ${r}`)));

      // An administrator role nobody confirmed opens nothing.
      await db.exec(`INSERT INTO institution.institution_role (institution_id, user_id, role)
                     SELECT institution_id, id, 'admin' FROM person WHERE name = 'vesna'`);
      for (const path of [...ROUTES, ...BAD]) await refused(TOKENS.vesna, 403, path);

      // The operator revokes Lea: her live session reads nothing from that moment.
      await db.exec(
        "SELECT institution.revoke_institution_admin(pg_temp.id('lea'), 'Opoziv lea/2026')",
      );
      for (const path of [...ROUTES, ...BAD]) await refused(TOKENS.lea, 403, path);
      // Iva still reads her own institution.
      expect((await get(TOKENS.iva, ROUTES[1])).status).toBe(200);

      // No refusal above left a record.
      expect(await records()).toEqual([
        ...ADMINS.flatMap((name) => exports.map((r) => `${name} ${r}`)),
        "iva totals",
      ]);
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
});
