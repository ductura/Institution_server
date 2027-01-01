import { afterEach, expect, it, vi } from "vitest";

import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../../contracts/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createWorkSourceBibliographyRoutesFor } from "./bibliography.ts";

// ED-FAK-04-SRV: the import once the added types may be written. Here none is held back, as it will
// be when the web reads them all; bibliography.integration.test.ts has the state of today.
vi.mock("../../domain/document/schema.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  ...Object.fromEntries([["SOURCE_TYPES_NOT_WRITTEN", []]]),
}));

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "D".repeat(43);
const ASSIGNMENT = "00000000-0000-4000-8000-0000000000a1";
const INSTANT = new Date("2026-12-11T10:00:00.000Z");
const FILE = [
  "@mastersthesis{a, author={Matić, Ana}, title={Kompost u gradu}, school={Primjerni fakultet}, year={2024}}",
  "@book{b, title={Knjiga o vrtu}}",
  "@dataset{c, title={Mjerenja vlage}, publisher={Primjerni repozitorij}, version={2}}",
  "@dataset{d, title={Mjerenja vlage}}",
].join("\n");

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

it("keeps an entry of an added type as that type and answers by the contract", async () => {
  const rows: Record<string, unknown>[] = [];
  const saved: string[] = [];
  const withActor: WithActor = async (_token, run) =>
    run({
      async query<R>(sql: string, values?: readonly unknown[]) {
        if (sql.includes("save_work_source")) {
          saved.push(sql);
          const record = JSON.parse(String(values?.[1])) as { id: string };
          const [doi, isbn, undated] = values?.slice(2) ?? [];
          const at = { requirement: null, createdAt: INSTANT, updatedAt: INSTANT };
          rows.push({ id: record.id, record, doi, isbn, undated, ...at });
          return { rows: rows.slice(-1) as R[], rowCount: 1 };
        }
        const read = sql.includes("institution.work_source_entries(") ? rows : [];
        return { rows: read as R[], rowCount: read.length };
      },
    });
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createWorkSourceBibliographyRoutesFor({ withActor }),
  });
  const base = `http://127.0.0.1:${running.port}/api/v1/student/assignments/${ASSIGNMENT}`;
  const answer = await fetch(`${base}/bibliography-entries`, {
    method: "POST",
    headers: {
      cookie: `__Host-ductus_session=${TOKEN}`,
      origin: ORIGIN,
      "content-type": "application/json",
    },
    body: JSON.stringify({ format: "bibtex", text: FILE }),
  });
  expect(answer.status).toBe(200);
  const body = (await answer.json()) as { imported: { id: string }[] };
  const route = ROUTES.find(({ id }) => id === "student.work-source-entries.import.post")!;
  expect([...Value.Errors(route.responses[0]!.body!, body)]).toEqual([]);
  expect(body).toMatchObject({
    imported: [
      {
        record: {
          type: "thesis",
          title: "Kompost u gradu",
          institution: "Primjerni fakultet",
          thesisKind: "graduate",
          year: 2024,
        },
        missing: [],
        hasStyleRule: false,
      },
      { record: { type: "book", title: "Knjiga o vrtu" }, hasStyleRule: true },
      {
        record: { type: "dataset", repository: "Primjerni repozitorij", version: "2" },
        hasStyleRule: false,
      },
    ],
    duplicates: [{ index: 3, of: body.imported[2]?.id, by: "title" }],
    rejected: [],
  });
  expect(saved).toHaveLength(3);
  expect(saved.every((sql) => sql.includes("save_work_source_entry("))).toBe(true);
});
