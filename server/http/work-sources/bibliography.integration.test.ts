import { afterEach, expect, it, vi } from "vitest";

import { BIBLIOGRAPHY_TEXT_MAX } from "../../contracts/index.ts";
import { planBibliographyImport, type WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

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

async function fixture(initial: Row[], failSaveAt?: number, listDelayMs = 0, exportLimit?: number) {
  let rows = initial;
  let saves = 0;
  const calls = vi.fn();
  const withActor: WithActor = async (token, run) => {
    expect(token).toBe(TOKEN);
    return run({
      async query<R>(sql: string, values?: readonly unknown[]) {
        calls(sql, values);
        if (sql.includes("institution.work_sources(")) {
          // The list as it was when the read began, however long the read takes.
          const seen = rows;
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
        return { rows: [{ touched: true }] as R[], rowCount: 1 };
      },
    });
  };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createWorkSourceBibliographyRoutesFor({
      withActor,
      ...(exportLimit === undefined ? {} : { exportLimit }),
    }),
  });
  const base = `http://127.0.0.1:${running.port}/api/v1/student/assignments/${ASSIGNMENT}/bibliography`;
  return { upload: base, download: base, calls };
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
    { format: "ris", text: "x".repeat(BIBLIOGRAPHY_TEXT_MAX + 1) },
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

it("takes a file of exactly the text limit and refuses one unit more, saving nothing", async () => {
  const { upload, calls } = await fixture([]);
  // A valid CSL JSON file padded with white space after the array (JSON allows it) to the limit.
  const entry = JSON.stringify([
    {
      type: "book",
      title: "Izmišljena knjiga na granici",
      author: [{ family: "Rub", given: "Ana" }],
    },
  ]);
  const atLimit = entry.padEnd(BIBLIOGRAPHY_TEXT_MAX, " ");
  const over = await post(upload, { format: "csl-json", text: `${atLimit} ` });
  expect(over.status).toBe(422);
  expect(calls.mock.calls.filter(([sql]) => String(sql).includes("save_work_source("))).toEqual([]);
  const at = await post(upload, { format: "csl-json", text: atLimit });
  expect(at.status).toBe(200);
  expect(((await at.json()) as { imported: unknown[] }).imported).toHaveLength(1);
}, 60_000);

it("refuses an export longer than an import takes with 413 and writes nothing", async () => {
  const one = await fixture([stored()]);
  const read = (url: string) => fetch(`${url}?format=bibtex`, { headers: { cookie: COOKIE } });
  const full = (await (await read(one.download)).json()) as { text: string };
  await running?.close();
  const exact = await fixture([stored()], undefined, 0, full.text.length);
  expect(((await (await read(exact.download)).json()) as { text: string }).text).toBe(full.text);
  await running?.close();
  const short = await fixture([stored()], undefined, 0, full.text.length - 1);
  const refused = await read(short.download);
  expect(refused.status).toBe(413);
  expect(await refused.json()).toMatchObject({ code: "too_large" });
});

it("exports a list of the largest allowed articles whole in every format, and each file imports", async () => {
  // 500 articles of the largest shape: 50 authors with the longest names, the longest title and
  // journal. The limit is derived from the widest export, so none of the three files is refused.
  const uuid = (i: number) => `00000000-0000-4000-8000-${String(0xc000 + i).padStart(12, "0")}`;
  const rows = Array.from({ length: 500 }, (_, i) =>
    stored({
      id: uuid(i),
      record: {
        id: uuid(i),
        type: "article",
        authors: Array.from({ length: 50 }, () => ({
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
  const { download } = await fixture(rows);
  let next = 0;
  for (const format of ["bibtex", "ris", "csl-json"] as const) {
    const answer = await fetch(`${download}?format=${format}`, { headers: { cookie: COOKIE } });
    expect(answer.status, format).toBe(200);
    const { text, count } = (await answer.json()) as { text: string; count: number };
    expect(count).toBe(500);
    expect(text.length).toBeLessThanOrEqual(BIBLIOGRAPHY_TEXT_MAX);
    const plan = planBibliographyImport({
      format,
      text,
      today: "2026-12-12",
      existing: [],
      newId: () => `00000000-0000-4000-8000-${String((next += 1)).padStart(12, "0")}`,
    });
    expect(plan).toMatchObject({ ok: true, rejected: [] });
    expect(plan.ok && plan.added).toHaveLength(500);
  }
}, 60_000);
