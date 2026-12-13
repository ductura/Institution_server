// The administrator's import of the institution's teachers in the dev fake server
// (NF-A-UVOZ-NASTAVNIKA-SRV): a preview that imports nobody, a confirmation that makes the
// preview's new rows candidates once, and the read of an import with each candidate's account
// (bound by the invented AAI@EduHr identifier of the fake's accounts). Only the administrator of
// the one institution, as the real RPCs. Every person and identifier is invented.
import { randomUUID } from "node:crypto";

import { parseRosterCsv } from "../../../server/institution/index.ts";

import type { Operations } from "../../contracts/index.ts";

import { FAKE_AAI_IDENTIFIERS } from "./roster-import-routes.ts";
import type { Handlers } from "./server.ts";
import type { Account, State } from "./state.ts";

const VALID_FOR_MS = 30 * 60 * 1000;

type Row = { readonly identifier: string; readonly givenName: string; readonly familyName: string };
type TeacherImport = {
  readonly createdAt: Date;
  readonly expiresAt: Date;
  readonly rowCount: number;
  readonly rows: readonly Row[];
  confirmed: { at: Date; imported: number; alreadyImported: number } | null;
};
type Store = {
  imports: Map<string, TeacherImport>;
  candidates: Map<string, Row & { importId: string }>;
};
const stores = new WeakMap<State, Store>();
const storeOf = (state: State): Store => {
  let found = stores.get(state);
  if (found === undefined)
    stores.set(state, (found = { imports: new Map(), candidates: new Map() }));
  return found;
};
const isAdmin = (account: Account | null): account is Account =>
  account?.roles.includes("institution_admin") ?? false;
type PreviewRow = Operations["institution.teacher-imports.post"]["success"]["body"]["rows"][number];
const key = (name: string) => name.trim().replace(/\s+/gu, " ").toLowerCase();
const accountOf = (state: State, identifier: string) =>
  state.accounts.find((a) => FAKE_AAI_IDENTIFIERS[a.key] === identifier);

/** For tests: an unconfirmed import of these rows, valid until expiresAt. */
export function plantTeacherImport(
  state: State,
  importId: string,
  rows: readonly Row[],
  expiresAt: Date,
): void {
  storeOf(state).imports.set(importId, {
    createdAt: new Date(0),
    expiresAt,
    rowCount: rows.length,
    rows,
    confirmed: null,
  });
}

export const TEACHER_IMPORT_HANDLERS: Handlers = {
  "institution.teacher-imports.post": ({ state, account, body, now }) => {
    if (!isAdmin(account)) return { error: "forbidden" };
    const parsed = parseRosterCsv(body.csv);
    if (!parsed.ok) return { error: parsed.error };
    const store = storeOf(state);
    const kept: Row[] = [];
    const rows = parsed.rows.map((row): PreviewRow => {
      const cells = {
        line: row.line,
        identifier: row.identifier,
        givenName: row.givenName,
        familyName: row.familyName,
      };
      if (row.problem !== null)
        return { ...cells, status: "unsuitable" as const, reason: row.problem };
      if (store.candidates.has(row.identifier)) {
        return { ...cells, status: "already_imported" as const, reason: null };
      }
      const found = accountOf(state, row.identifier);
      if (
        found !== undefined &&
        (key(found.givenName) !== key(row.givenName) ||
          key(found.familyName) !== key(row.familyName))
      ) {
        return { ...cells, status: "unsuitable" as const, reason: "name_mismatch" as const };
      }
      kept.push({
        identifier: row.identifier,
        givenName: row.givenName,
        familyName: row.familyName,
      });
      return { ...cells, status: "new" as const, reason: null };
    });
    const importId = randomUUID();
    const expiresAt = new Date(now.getTime() + VALID_FOR_MS);
    store.imports.set(importId, {
      createdAt: now,
      expiresAt,
      rowCount: parsed.rows.filter((row) => row.problem === null).length,
      rows: kept,
      confirmed: null,
    });
    const count = (status: string) => rows.filter((row) => row.status === status).length;
    return {
      status: 200,
      body: {
        importId,
        expiresAt: expiresAt.toISOString(),
        counts: {
          new: count("new"),
          alreadyImported: count("already_imported"),
          unsuitable: count("unsuitable"),
        },
        rows,
      },
    };
  },
  "institution.teacher-import-confirm.post": ({ state, account, params, now }) => {
    if (!isAdmin(account)) return { error: "forbidden" };
    const store = storeOf(state);
    const importId = params.importId.toLowerCase();
    const found = store.imports.get(importId);
    if (found === undefined) return { error: "not_found" };
    const answer = (again: boolean) => ({
      status: 200 as const,
      body: {
        imported: found.confirmed!.imported,
        alreadyImported: found.confirmed!.alreadyImported,
        alreadyConfirmed: again,
      },
    });
    if (found.confirmed !== null) return answer(true);
    if (now >= found.expiresAt) return { error: "import_expired" };
    let imported = 0;
    for (const row of found.rows) {
      if (store.candidates.has(row.identifier)) continue;
      store.candidates.set(row.identifier, { ...row, importId });
      imported += 1;
    }
    found.confirmed = { at: now, imported, alreadyImported: found.rows.length - imported };
    return answer(false);
  },
  "institution.teacher-import.get": ({ state, account, params }) => {
    if (!isAdmin(account)) return { error: "forbidden" };
    const store = storeOf(state);
    const importId = params.importId.toLowerCase();
    const found = store.imports.get(importId);
    if (found === undefined) return { error: "not_found" };
    const candidates = [...store.candidates.values()]
      .filter((c) => c.importId === importId)
      .sort(
        (a, b) =>
          a.familyName.localeCompare(b.familyName, "hr") ||
          a.givenName.localeCompare(b.givenName, "hr") ||
          (a.identifier < b.identifier ? -1 : 1),
      )
      .map((c) => ({
        identifier: c.identifier,
        givenName: c.givenName,
        familyName: c.familyName,
        personId: accountOf(state, c.identifier)?.id ?? null,
      }));
    return {
      status: 200,
      body: {
        importId,
        createdAt: found.createdAt.toISOString(),
        rowCount: found.rowCount,
        confirmedAt: found.confirmed?.at.toISOString() ?? null,
        imported: found.confirmed?.imported ?? null,
        alreadyImported: found.confirmed?.alreadyImported ?? null,
        candidates,
      },
    };
  },
};
