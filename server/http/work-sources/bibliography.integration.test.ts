import { randomUUID } from "node:crypto";

import { afterEach, expect, it, vi } from "vitest";

import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import {
  BIBLIOGRAPHY_TEXT_LIMIT,
  planBibliographyImport,
  serializeBibliography,
} from "../../database/index.ts";

import { createWorkSourceBibliographyRoutesFor } from "./bibliography.ts";

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "D".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const ASSIGNMENT = "00000000-0000-4000-8000-0000000000a1";
const EXISTING = "00000000-0000-4000-8000-00000000c0a1";
const INSTANT = new Date("2026-12-11T10:00:00.000Z");
const HEADERS = { cookie: COOKIE, origin: ORIGIN, "content-type": "application/json" };
const RECORD = {
  id: EXISTING,
  type: "book",
  authors: [{ kind: "person", family: "Izmišljeni", given: "Autor" }],
  year: 2019,
  title: "Izmišljena knjiga o kućnom kompostiranju",
  place: "Izmišljeni grad",
  publisher: "Izmišljena naklada",
};
const FILE = [
  "TY  - BOOK",
  "AU  - Izmišljeni, Autor",
  "TI  - Izmišljena knjiga o kućnom kompostiranju!",
  "ER  - ",
  "",
  "TY  - JOUR",
  "AU  - Drugi, Autor",
  "TI  - Novi izmišljeni rad",
  "JO  - Časopis za izmišljeno",
  "PY  - 2021",
  "DO  - 10.9999/Novi.1",
  "ER  - ",
  "",
  "TY  - GEN",
  "AU  - Treći, Autor",
  "TI  - Nepodržana vrsta",
  "ER  - ",
].join("\n");

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

type Row = Record<string, unknown>;
const stored = (extra: Row = {}): Row => ({
  id: EXISTING,
  record: RECORD,
  doi: null,
  isbn: null,
  undated: false,
  requirement: null,
  createdAt: INSTANT,
  updatedAt: INSTANT,
  ...extra,
});

async function fixture(
  initial: Row[],
  failSaveAt?: number,
  listDelayMs = 0,
  // Another session's write that lands just before the n-th read of the list (from 1).
  beforeList?: (n: number) => Row | undefined,
) {
  let rows = initial;
  let saves = 0;
  let lists = 0;
  const calls = vi.fn();
  // The statements of each transaction, in order.
  const transactions: string[][] = [];
  const withActor: WithActor = async (token, run) => {
    expect(token).toBe(TOKEN);
    const statements: string[] = [];
    transactions.push(statements);
    return run({
      async query<R>(sql: string, values?: readonly unknown[]) {
        calls(sql, values);
        statements.push(sql);
        if (/institution\.work_source(?:s|_records|_entries)\(/u.test(sql)) {
          lists += 1;
          const other = beforeList?.(lists);
          if (other !== undefined) rows = [...rows, other];
          // The list as it was when the read began, however long the read takes.
          const seen = /work_source_(?:records|entries)\(/u.test(sql)
            ? rows
            : rows.filter((row) => row.extended !== true);
          if (listDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, listDelayMs));
          return { rows: seen as R[], rowCount: seen.length };
        }
        if (sql.includes("institution.save_work_source(")) {
          saves += 1;
          if (saves === failSaveAt) throw new Error("database down");
          const record = JSON.parse(String(values?.[1])) as { id: string };
          const row = stored({
            id: record.id,
            record,
            doi: values?.[2],
            isbn: values?.[3],
            undated: values?.[4],
          });
          rows = [...rows, row];
          return { rows: [row] as R[], rowCount: 1 };
        }
        if (/institution\.save_work_source_(?:record|entry)\(/u.test(sql)) {
          const record = JSON.parse(String(values?.[1])) as { id: string };
          const [doi, isbn, undated, extended] = values?.slice(2) ?? [];
          const row = stored({ id: record.id, record, doi, isbn, undated, extended });
          rows = [...rows, row];
          return { rows: [row] as R[], rowCount: 1 };
        }
        return { rows: [{ touched: true }] as R[], rowCount: 1 };
      },
    });
  };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createWorkSourceBibliographyRoutesFor({ withActor }),
  });
  const base = `http://127.0.0.1:${running.port}/api/v1/student/assignments/${ASSIGNMENT}/bibliography`;
  return {
    upload: base,
    download: base,
    records: `${base}-records`,
    entries: `${base}-entries`,
    calls,
    transactions,
  };
}

const post = (url: string, body: unknown, headers: Record<string, string> = HEADERS) =>
  fetch(url, { method: "POST", headers, body: JSON.stringify(body) });

it("adds new entries, skips a repeat of the list, rejects what cannot be a source", async () => {
  const { upload, calls } = await fixture([stored()]);
  const answer = await post(upload, { format: "ris", text: FILE });
  expect(answer.status).toBe(200);
  const body = (await answer.json()) as {
    imported: { id: string; doi: string; record: { title: string } }[];
    duplicates: unknown[];
    rejected: unknown[];
  };
  expect(body.imported).toHaveLength(1);
  expect(body.imported[0]).toMatchObject({
    doi: "10.9999/novi.1",
    record: { title: "Novi izmišljeni rad", type: "article", year: 2021 },
  });
  expect(body.duplicates).toEqual([{ index: 0, of: EXISTING, by: "title" }]);
  expect(body.rejected).toEqual([{ index: 2, reason: "unsupported_type" }]);
  // Only the one new source went to the database, by the same call as a source typed by hand.
  const saves = calls.mock.calls.filter(([sql]) => String(sql).includes("save_work_source("));
  expect(saves).toHaveLength(1);
  expect(saves[0]![1]![0]).toBe(ASSIGNMENT);

  // The same file again adds nothing: what was saved is now a duplicate by DOI.
  const again = (await (await post(upload, { format: "ris", text: FILE })).json()) as typeof body;
  expect(again.imported).toEqual([]);
  expect(again.duplicates).toEqual([
    { index: 0, of: EXISTING, by: "title" },
    { index: 1, of: body.imported[0]!.id, by: "doi" },
  ]);
});

// ED-POB-26-SRV: the import that keeps an entry as document v5 holds a source.
const INCOMPLETE_FILE = [
  "TY  - BOOK",
  "TI  - Knjiga bez ijednog podatka",
  "ET  - 2. izdanje",
  "ER  - ",
  "",
  "TY  - BOOK",
  "AU  - Bez, Naslova",
  "ER  - ",
].join("\n");

it("keeps an incomplete entry with what the file has, and exports it again", async () => {
  const { records, upload, download, calls } = await fixture([stored()]);
  const answer = await post(records, { format: "ris", text: INCOMPLETE_FILE });
  expect(answer.status).toBe(200);
  const body = (await answer.json()) as { imported: { id: string }[] };
  expect(body).toEqual({
    imported: [
      {
        id: expect.any(String),
        record: {
          id: body.imported[0]?.id,
          type: "book",
          title: "Knjiga bez ijednog podatka",
          edition: "2. izdanje",
        },
        missing: ["authors", "year", "place", "publisher"],
        requirement: null,
        createdAt: INSTANT.toISOString(),
        updatedAt: INSTANT.toISOString(),
      },
    ],
    duplicates: [],
    rejected: [{ index: 1, reason: "missing_title" }],
  });
  const [save] = calls.mock.calls.filter(([sql]) =>
    String(sql).includes("save_work_source_record("),
  );
  // No DOI, no ISBN, no year, and marked as a record only v5 can hold.
  expect(save?.[1]?.slice(2)).toEqual([null, null, true, true]);

  // The same file again adds nothing, and the import of complete records still refuses the entry.
  const again = await (await post(records, { format: "ris", text: INCOMPLETE_FILE })).json();
  expect(again).toMatchObject({
    imported: [],
    duplicates: [{ index: 0, of: body.imported[0]?.id, by: "title" }],
  });
  const old = await (await post(upload, { format: "ris", text: INCOMPLETE_FILE })).json();
  expect(old).toMatchObject({ imported: [], rejected: [{ index: 0 }, { index: 1 }] });

  const file = await fetch(`${download}?format=bibtex`, { headers: { cookie: COOKIE } });
  const exported = (await file.json()) as { count: number; text: string };
  expect(exported.count).toBe(2);
  expect(exported.text).toContain("Knjiga bez ijednog podatka");
  expect(exported.text).toContain("edition = {2. izdanje}");
  expect(exported.text).not.toMatch(/undefined|null/u);
});

it.each(["records", "entries"] as const)("refuses the %s import alike", async (which) => {
  const { [which]: records, calls } = await fixture([]);
  const file = { format: "ris", text: INCOMPLETE_FILE };
  const anonymous = { origin: ORIGIN, "content-type": "application/json" };
  expect((await post(records, file, anonymous)).status).toBe(401);
  expect((await post(records, file, { ...HEADERS, origin: "https://x.invalid" })).status).toBe(403);
  expect((await post(records, { ...file, extra: 1 })).status).toBe(422);
  expect((await post(records, { format: "csl-json", text: "[]" })).status).toBe(422);
  expect((await post(records.replace(ASSIGNMENT, "%zz"), file)).status).toBe(404);
  expect(calls.mock.calls.filter(([sql]) => /save_work_source/u.test(String(sql)))).toEqual([]);
});

// ED-FAK-04-SRV: until a type is written, its entry is answered as on the records route
// (bibliography-entries.integration.test.ts has the types taken).
it("imports to the list of all types as the records route does, with hasStyleRule", async () => {
  const thesis = ["TY  - THES", "TI  - Rad o kompostu", "ER  - "].join("\n");
  const file = { format: "ris", text: `${INCOMPLETE_FILE}\n${FILE}` };
  const first = await fixture([stored()]);
  const old = (await (await post(first.records, file)).json()) as Row & { imported: Row[] };
  await running?.close();
  const { entries, calls } = await fixture([stored()]);
  const answer = await post(entries, file);
  expect(answer.status).toBe(200);
  const body = (await answer.json()) as Row & { imported: Row[] };
  const plain = ({ imported, ...rest }: Row & { imported: Row[] }) => ({
    ...rest,
    imported: imported.map(({ id: _id, hasStyleRule: _rule, record, ...source }) => ({
      ...source,
      record: { ...(record as Row), id: undefined },
    })),
  });
  expect(plain(body)).toEqual(plain(old));
  expect(body.imported.length).toBeGreaterThan(1);
  expect(body.imported.every(({ hasStyleRule }) => hasStyleRule === true)).toBe(true);
  const saves = calls.mock.calls.filter(([sql]) => /save_work_source/u.test(String(sql)));
  expect(saves.every(([sql]) => String(sql).includes("save_work_source_entry("))).toBe(true);
  // The same file again adds nothing.
  expect(await (await post(entries, file)).json()).toMatchObject({ imported: [] });
  // A thesis is kept as one here, which the records route has no type for.
  const kept = (await (await post(entries, { format: "ris", text: thesis })).json()) as {
    imported: Row[];
  };
  expect(kept.imported).toMatchObject([{ record: { type: "thesis" }, hasStyleRule: false }]);
});

it("refuses a bad session, media type, JSON, shape or file without saving anything", async () => {
  const { upload, calls } = await fixture([]);
  expect(
    (await post(upload, {}, { origin: ORIGIN, "content-type": "application/json" })).status,
  ).toBe(401);
  expect((await post(upload, {}, { ...HEADERS, origin: "https://x.invalid" })).status).toBe(403);
  expect((await post(upload, {}, { ...HEADERS, "content-type": "text/plain" })).status).toBe(415);
  expect((await fetch(upload, { method: "POST", headers: HEADERS, body: "{" })).status).toBe(400);
  for (const bad of [
    {},
    { format: "docx", text: "x" },
    { format: "ris", text: "" },
    { format: "ris", text: "x".repeat(500_001) },
    { format: "ris", text: "x", extra: 1 },
  ]) {
    expect((await post(upload, bad)).status).toBe(422);
  }
  // A file that cannot be read as a whole, empty, or with too many entries.
  expect((await post(upload, { format: "bibtex", text: "@book{k, title = {open" })).status).toBe(
    422,
  );
  expect((await post(upload, { format: "csl-json", text: "[]" })).status).toBe(422);
  expect(
    (await post(upload, { format: "csl-json", text: JSON.stringify(Array(501).fill({})) })).status,
  ).toBe(422);
  expect(calls.mock.calls.filter(([sql]) => String(sql).includes("save_work_source("))).toEqual([]);
});

it("answers 404 for a malformed assignment id", async () => {
  const { upload } = await fixture([]);
  expect(
    (await post(upload.replace(ASSIGNMENT, "%zz"), { format: "ris", text: FILE })).status,
  ).toBe(404);
});

it("answers 404 when the database refuses the assignment (a stranger's work)", async () => {
  const withActor: WithActor = async () => {
    throw Object.assign(new Error("refused"), { code: "ZD403" });
  };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createWorkSourceBibliographyRoutesFor({ withActor }),
  });
  const base = `http://127.0.0.1:${running.port}/api/v1/student/assignments/${ASSIGNMENT}/bibliography`;
  expect((await post(base, { format: "ris", text: FILE })).status).toBe(404);
  expect((await fetch(`${base}?format=ris`, { headers: { cookie: COOKIE } })).status).toBe(404);
});

it("503 when saving fails; sending the file again skips what was saved", async () => {
  const { upload } = await fixture([], 2);
  const two = JSON.stringify([
    {
      type: "book",
      title: "Prva izmišljena",
      author: [{ family: "A", given: "B" }],
      issued: { "date-parts": [[2020]] },
    },
    {
      type: "book",
      title: "Druga izmišljena",
      author: [{ family: "C", given: "D" }],
      issued: { "date-parts": [[2021]] },
    },
  ]);
  expect((await post(upload, { format: "csl-json", text: two })).status).toBe(503);
  const again = (await (await post(upload, { format: "csl-json", text: two })).json()) as {
    imported: unknown[];
    duplicates: unknown[];
  };
  expect(again.duplicates).toHaveLength(1);
  expect(again.imported).toHaveLength(1);
});

it("writes the list as a file of the format, empty list included, and refuses a bad query", async () => {
  const { download } = await fixture([stored({ doi: "10.9999/x" })]);
  const read = (query: string) => fetch(`${download}${query}`, { headers: { cookie: COOKIE } });
  const bib = await read("?format=bibtex");
  expect(bib.status).toBe(200);
  expect(bib.headers.get("cache-control")).toBe("no-store");
  expect(await bib.json()).toMatchObject({
    format: "bibtex",
    fileName: "literatura.bib",
    count: 1,
    text: expect.stringContaining("doi = {10.9999/x}"),
  });
  const csl = (await (await read("?format=csl-json")).json()) as { text: string };
  expect(JSON.parse(csl.text)).toHaveLength(1);
  expect((await fetch(`${download}?format=ris`)).status).toBe(401);
  for (const query of ["", "?format=docx", "?format=ris&format=ris", "?format=ris&x=1", "?x=1"]) {
    expect((await read(query)).status, query).toBe(422);
  }
  await running?.close();
  const empty = await fixture([]);
  const none = await fetch(`${empty.download}?format=ris`, { headers: { cookie: COOKIE } });
  expect(await none.json()).toEqual({
    format: "ris",
    fileName: "literatura.ris",
    count: 0,
    text: "",
  });
});

// ED-FAK-04-SRV: the list of the export is the one with every type.
it("writes a source of a type only v5 has too", async () => {
  const record = { id: uuidOf(1), type: "standard", title: "Norma", standardNumber: "HRN 690" };
  const { download } = await fixture([stored(), stored({ id: uuidOf(1), record, undated: true })]);
  const answer = await fetch(`${download}?format=ris`, { headers: { cookie: COOKIE } });
  expect(await answer.json()).toMatchObject({
    count: 2,
    text: expect.stringMatching(/TY {2}- STAND\nTI {2}- Norma\nM1 {2}- HRN 690\nER/u),
  });
});

it("two uploads of the same file at the same time add each source once", async () => {
  // The read of the list is slow, so without the queue both uploads would read an empty list.
  const { upload, calls } = await fixture([], undefined, 30);
  const body = { format: "ris", text: FILE };
  const [a, b] = await Promise.all([post(upload, body), post(upload, body)]);
  expect(a.status).toBe(200);
  expect(b.status).toBe(200);
  const first = (await a.json()) as { imported: unknown[]; duplicates: unknown[] };
  const second = (await b.json()) as { imported: unknown[]; duplicates: unknown[] };
  expect(first.imported.length + second.imported.length).toBe(2);
  expect(second.duplicates.length + first.duplicates.length).toBeGreaterThanOrEqual(2);
  const saves = calls.mock.calls.filter(([sql]) => String(sql).includes("save_work_source("));
  expect(saves).toHaveLength(2);
});

// 500 articles of one shape: `authors` authors with the longest names, the longest title and journal.
const uuidOf = (i: number) => `00000000-0000-4000-8000-${String(0xc000 + i).padStart(12, "0")}`;
const bigRows = (authors: number): Row[] =>
  Array.from({ length: 500 }, (_, i) =>
    stored({
      id: uuidOf(i),
      record: {
        id: uuidOf(i),
        type: "article",
        authors: Array.from({ length: authors }, () => ({
          kind: "person",
          family: "F".repeat(200),
          given: "G".repeat(200),
        })),
        year: 2020,
        title: `${"T".repeat(990)} ${String(i).padStart(5, "0")}`,
        journal: "J".repeat(500),
        volume: "V".repeat(50),
        issue: "I".repeat(50),
        pages: "1-9",
      },
    }),
  );
const exportedLength = (format: "bibtex" | "ris" | "csl-json", rows: Row[]) =>
  serializeBibliography(
    format,
    rows.map((row) => ({ ...row, record: row.record }) as never),
  ).length;

it("the largest allowed list is refused in every format, and nothing is written past what the import takes", async () => {
  const { download } = await fixture(bigRows(50));
  for (const format of ["bibtex", "ris", "csl-json"] as const) {
    const answer = await fetch(`${download}?format=${format}`, { headers: { cookie: COOKIE } });
    expect(answer.status, format).toBe(413);
    expect(((await answer.json()) as { code: string }).code).toBe("too_large");
  }
});

it("a list just under the limit is exported whole and every file written is imported again", async () => {
  // The most authors per source for which the RIS file still fits: found by measuring, not assumed.
  let fit = 0;
  for (let authors = 1; authors <= 50; authors += 1) {
    if (exportedLength("ris", bigRows(authors)) > BIBLIOGRAPHY_TEXT_LIMIT) break;
    fit = authors;
  }
  expect(fit).toBeGreaterThan(0);
  expect(fit).toBeLessThan(50);
  for (const format of ["bibtex", "ris", "csl-json"] as const) {
    const rows = bigRows(fit);
    const { download } = await fixture(rows);
    const answer = await fetch(`${download}?format=${format}`, { headers: { cookie: COOKIE } });
    if (exportedLength(format, rows) > BIBLIOGRAPHY_TEXT_LIMIT) {
      expect(answer.status, format).toBe(413);
    } else {
      expect(answer.status, format).toBe(200);
      const { text, count } = (await answer.json()) as { text: string; count: number };
      expect(text.length).toBeLessThanOrEqual(BIBLIOGRAPHY_TEXT_LIMIT);
      const plan = planBibliographyImport({
        format,
        text,
        today: "2026-12-12",
        existing: [],
        newId: randomUUID,
      });
      expect(plan).toMatchObject({ ok: true, rejected: [], duplicates: [] });
      expect(plan.ok && plan.added.length).toBe(count);
    }
    await running?.close();
    running = undefined;
  }
  // One author more and RIS no longer fits: the refusal is the limit, not the shape.
  const over = await fixture(bigRows(fit + 1));
  const refused = await fetch(`${over.download}?format=ris`, { headers: { cookie: COOKIE } });
  expect(refused.status).toBe(413);
});

it("re-reads the list under the work's lock for each entry: another session's save is a repeat, not a second copy", async () => {
  // SRV-LIT-UVOZ-ATOM: the second session saves the DOI of entry 1 after this upload has read the
  // list for entry 0. A single read of the list for the whole file (the import before this task)
  // saves it a second time; here entry 1 finds it as a repeat.
  const other = stored({
    id: "00000000-0000-4000-8000-00000000c0b2",
    record: { ...RECORD, id: "00000000-0000-4000-8000-00000000c0b2", title: "Tuđi spremljeni" },
    doi: "10.9999/novi.1",
  });
  const { upload, calls, transactions } = await fixture([stored()], undefined, 0, (n) =>
    n === 3 ? other : undefined,
  );
  const answer = await post(upload, { format: "ris", text: FILE });
  expect(answer.status).toBe(200);
  expect(await answer.json()).toEqual({
    imported: [],
    duplicates: [
      { index: 0, of: EXISTING, by: "title" },
      { index: 1, of: other.id, by: "doi" },
    ],
    rejected: [{ index: 2, reason: "unsupported_type" }],
  });
  expect(calls.mock.calls.filter(([sql]) => String(sql).includes("save_work_source("))).toEqual([]);
  // The access read, then one transaction per entry: the lock of the student's list first (the key
  // of save_work_source), then the list, and a save only after both.
  const perEntry = transactions.filter((t) =>
    t.some((sql) => sql.includes("pg_advisory_xact_lock")),
  );
  expect(perEntry).toHaveLength(2);
  for (const statements of perEntry) {
    expect(statements[0]).toContain(
      "pg_advisory_xact_lock(pg_catalog.hashtextextended('work_source:' || $1::uuid || ':' || app.current_user_id(), 0))",
    );
    expect(statements[1]).toContain("institution.work_source_entries(");
    expect(statements.slice(2).every((sql) => sql.includes("save_work_source("))).toBe(true);
  }
});

it("a list filled by another session between two entries answers list_full, with no save past the bound", async () => {
  const at499 = Array.from({ length: 499 }, (_, i) =>
    stored({ id: uuidOf(i), record: { ...RECORD, id: uuidOf(i), title: `Izmišljeni ${i}` } }),
  );
  const filler = stored({
    id: uuidOf(499),
    record: { ...RECORD, id: uuidOf(499), title: "Tuđi petstoti" },
  });
  const file = JSON.stringify([
    {
      type: "book",
      title: "Prvi novi",
      author: [{ family: "A", given: "B" }],
      issued: { "date-parts": [[2020]] },
    },
    {
      type: "book",
      title: "Drugi novi",
      author: [{ family: "C", given: "D" }],
      issued: { "date-parts": [[2021]] },
    },
  ]);
  // Read 2 is the first entry's: the other session's 500th source is already there.
  const { upload, calls } = await fixture(at499, undefined, 0, (n) =>
    n === 2 ? filler : undefined,
  );
  const body = (await (await post(upload, { format: "csl-json", text: file })).json()) as {
    imported: unknown[];
    rejected: unknown[];
  };
  expect(body.imported).toEqual([]);
  expect(body.rejected).toEqual([
    { index: 0, reason: "list_full" },
    { index: 1, reason: "list_full" },
  ]);
  expect(calls.mock.calls.filter(([sql]) => String(sql).includes("save_work_source("))).toEqual([]);
});
