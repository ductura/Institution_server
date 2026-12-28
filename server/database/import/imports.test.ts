// The port of an import (SRV-1803) over a scripted transaction: the SQL and
// parameters each call sends, the mapping of rows, and the closed statuses for
// database errors and rows of an unexpected shape. The database itself is
// db/main/tests/208-import-event.sql.
import { describe, expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { WithActor } from "../index.ts";

import { createImports } from "./imports.ts";

const AT = new Date("2026-11-21T09:00:00.000Z");
const IMPORT_ID = "0b5c2a7e-3f1d-4c8e-9a6b-1d2e3f4a5b6c";
const EVENT_ID = "1b2c3d4e-5f60-4718-8293-a4b5c6d7e8f9";
const HASH = "4f".repeat(32);

type Row = Record<string, unknown>;
function scripted(results: (Row[] | Error)[]) {
  const calls: { text: string; values: readonly unknown[] }[] = [];
  const withActor = (async (_token, fn) =>
    fn({
      query: async (text: string, values: readonly unknown[] = []) => {
        calls.push({ text, values });
        const next = results.shift() ?? [];
        if (next instanceof Error) throw next;
        return { rows: next, rowCount: next.length };
      },
    } as never)) as WithActor;
  return { port: createImports(withRefs(withActor)), calls };
}
const dbError = (code: string) => Object.assign(new Error("izmišljena greška"), { code });

describe("createImports.gate", () => {
  it("asks the gate RPC with the work only", async () => {
    const run = scripted([[{ outcome: "allowed" }]]);
    expect(await run.port.gate("t", "doc-a")).toEqual({ status: "allowed" });
    expect(run.calls).toEqual([
      { text: "SELECT outcome FROM collaboration.import_gate($1)", values: ["doc-a"] },
    ]);
    expect(await scripted([[{ outcome: "not_allowed" }]]).port.gate("t", "d")).toEqual({
      status: "not_allowed",
    });
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "not_found"],
    ["ZD422", "invalid"],
    ["57014", "unavailable"],
  ])("maps %s to %s, never the message", async (code, status) => {
    expect(await scripted([dbError(code)]).port.gate("t", "d")).toEqual({ status });
  });

  it("is unavailable for a row of another shape", async () => {
    expect(await scripted([[{ outcome: "maybe" }]]).port.gate("t", "d")).toEqual({
      status: "unavailable",
    });
    expect(await scripted([[]]).port.gate("t", "d")).toEqual({ status: "unavailable" });
  });
});

describe("createImports.prepare", () => {
  const input = {
    documentId: "doc-a",
    importId: IMPORT_ID,
    manifest: "{}",
    manifestSha256: HASH,
    fileName: null,
  };
  it("sends the manifest, its hash and the name, never an owner, revision or time", async () => {
    const run = scripted([[{ outcome: "prepared", baseRevision: "7", preparedAt: AT }]]);
    expect(await run.port.prepare("t", input)).toEqual({
      status: "prepared",
      baseRevision: 7,
      preparedAt: AT.toISOString(),
    });
    expect(run.calls[0]!.text).toContain("collaboration.prepare_import($1, $2, $3, $4, $5)");
    expect(run.calls[0]!.values).toEqual(["doc-a", IMPORT_ID, "{}", HASH, null]);
  });

  it("ARH-S9b: with ids of a request key asks the function that answers a repeat", async () => {
    const run = scripted([
      [{ outcome: "prepared", baseRevision: "7", preparedAt: AT }],
      dbError("ZD422"),
    ]);
    expect(await run.port.prepare("t", { ...input, once: true })).toMatchObject({
      status: "prepared",
      baseRevision: 7,
    });
    expect(run.calls[0]!.text).toContain("collaboration.prepare_import_once($1, $2, $3, $4, $5)");
    expect(run.calls[0]!.values).toEqual(["doc-a", IMPORT_ID, "{}", HASH, null]);
    // The same id with another file: the row is there with other content.
    expect(await run.port.prepare("t", { ...input, once: true })).toEqual({ status: "invalid" });
  });

  it("stores ordered reader IDs with the keyed import, without falling back after a refusal", async () => {
    const run = scripted([
      [{ outcome: "prepared", baseRevision: "7", preparedAt: AT }],
      dbError("ZD409"),
    ]);
    const previewNodeIds = [
      "93342309-22af-44e1-b697-e628f5097e4f",
      "54bbbf37-ace5-4406-8abd-8493d820faaf",
    ];
    expect(await run.port.prepare("t", { ...input, previewNodeIds })).toEqual({
      status: "invalid",
    });
    expect(run.calls).toHaveLength(0);
    const request = { ...input, once: true, previewNodeIds };
    expect(await run.port.prepare("t", request)).toMatchObject({ status: "prepared" });
    expect(run.calls[0]!.text).toContain("collaboration.prepare_import_with_nodes(");
    expect(run.calls[0]!.values).toEqual(["doc-a", IMPORT_ID, "{}", HASH, null, previewNodeIds]);
    expect(
      await run.port.prepare("t", { ...request, previewNodeIds: [...previewNodeIds].reverse() }),
    ).toEqual({ status: "invalid" });
    expect(run.calls).toHaveLength(2);
  });

  it("answers not_allowed, and unavailable for a bad revision or time", async () => {
    expect(
      await scripted([
        [{ outcome: "not_allowed", baseRevision: null, preparedAt: null }],
      ]).port.prepare("t", input),
    ).toEqual({ status: "not_allowed" });
    expect(
      await scripted([[{ outcome: "prepared", baseRevision: "-1", preparedAt: AT }]]).port.prepare(
        "t",
        input,
      ),
    ).toEqual({ status: "unavailable" });
    expect(
      await scripted([
        [{ outcome: "prepared", baseRevision: 1, preparedAt: "jučer" }],
      ]).port.prepare("t", input),
    ).toEqual({ status: "unavailable" });
    expect(await scripted([dbError("ZD422")]).port.prepare("t", input)).toEqual({
      status: "invalid",
    });
    // ARH-S9b: the id of an earlier request with other content; the routes declare no 409.
    expect(await scripted([dbError("ZD409")]).port.prepare("t", { ...input, once: true })).toEqual({
      status: "invalid",
    });
  });
});

describe("createImports.confirm", () => {
  it("returns the one event for a confirmation and its retry", async () => {
    const run = scripted([
      [{ outcome: "confirmed", eventId: EVENT_ID }],
      [{ outcome: "already-confirmed", eventId: EVENT_ID }],
    ]);
    expect(await run.port.confirm("t", "doc-a", IMPORT_ID, HASH)).toEqual({
      status: "confirmed",
      eventId: EVENT_ID,
    });
    expect(await run.port.confirm("t", "doc-a", IMPORT_ID, HASH)).toEqual({
      status: "already-confirmed",
      eventId: EVENT_ID,
    });
    expect(run.calls[0]).toEqual({
      text: 'SELECT outcome, event_id AS "eventId" FROM collaboration.confirm_import($1, $2, $3)',
      values: ["doc-a", IMPORT_ID, HASH],
    });
  });

  it.each(["NOT_FOUND", "MANIFEST_MISMATCH", "EXPIRED", "IMPORT_NOT_ALLOWED", "REVISION_CHANGED"])(
    "passes the contract code %s through",
    async (code) => {
      expect(
        await scripted([[{ outcome: code, eventId: null }]]).port.confirm(
          "t",
          "d",
          IMPORT_ID,
          HASH,
        ),
      ).toEqual({ status: "rejected", code });
    },
  );

  it("is unavailable for an unknown outcome, a missing event or a rejection with an event", async () => {
    for (const row of [
      { outcome: "done", eventId: EVENT_ID },
      { outcome: "confirmed", eventId: null },
      { outcome: "EXPIRED", eventId: EVENT_ID },
    ]) {
      expect(await scripted([[row]]).port.confirm("t", "d", IMPORT_ID, HASH)).toEqual({
        status: "unavailable",
      });
    }
    expect(await scripted([dbError("ZD401")]).port.confirm("t", "d", IMPORT_ID, HASH)).toEqual({
      status: "unauthenticated",
    });
  });
});

describe("createImports.list", () => {
  const confirmed = {
    importId: IMPORT_ID,
    importKind: "file-upload",
    fileFormat: "docx",
    rawByteLength: 1024,
    fileName: "izmisljeni-esej.docx",
    baseRevision: "3",
    preparedAt: AT,
    state: "confirmed",
    confirmedAt: new Date(AT.getTime() + 1000),
    eventId: EVENT_ID,
  };
  const pending = { ...confirmed, state: "pending", confirmedAt: null, eventId: null };

  it("asks the list RPC with the work only and maps the metadata", async () => {
    const run = scripted([[confirmed, { ...pending, fileName: null }]]);
    const answer = await run.port.list("t", "doc-a");
    expect(run.calls).toHaveLength(1);
    expect(run.calls[0]!.text).toContain("collaboration.list_imports($1)");
    expect(run.calls[0]!.values).toEqual(["doc-a"]);
    expect(answer).toEqual({
      status: "listed",
      imports: [
        {
          importId: IMPORT_ID,
          importKind: "file-upload",
          fileFormat: "docx",
          rawByteLength: 1024,
          fileName: "izmisljeni-esej.docx",
          baseRevision: 3,
          preparedAt: AT.toISOString(),
          state: "confirmed",
          confirmedAt: new Date(AT.getTime() + 1000).toISOString(),
          eventId: EVENT_ID,
        },
        expect.objectContaining({
          state: "pending",
          fileName: null,
          confirmedAt: null,
          eventId: null,
        }),
      ],
    });
  });

  it("leaves out the file name while the names are withheld, and nothing else", async () => {
    const inner = (async (_token: unknown, run: (tx: unknown) => Promise<unknown>) =>
      run({ query: async () => ({ rows: [confirmed] }) })) as WithActor;
    const list = (ref: string, labels: Record<string, string>) =>
      createImports(withRefs(inner, labels)).list("t", ref);
    const open = await list("doc-a", {});
    if (open.status !== "listed") throw new Error("the list was expected");
    expect(open.imports[0]!.fileName).toBe("izmisljeni-esej.docx");
    expect(await list("label-a", { "label-a": "doc-a" })).toEqual({
      status: "listed",
      imports: [{ ...open.imports[0], fileName: null }],
    });
  });

  it("lists nothing for a work without imports", async () => {
    expect(await scripted([[]]).port.list("t", "d")).toEqual({ status: "listed", imports: [] });
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "not_found"],
    ["57014", "unavailable"],
  ])("maps %s to %s, never the message", async (code, status) => {
    expect(await scripted([dbError(code)]).port.list("t", "d")).toEqual({ status });
  });

  it.each([
    ["a confirmed import without an event", { ...confirmed, eventId: null }],
    ["a pending import with an event", { ...pending, eventId: EVENT_ID }],
    ["an unknown state", { ...pending, state: "cancelled" }],
    ["an unknown format", { ...pending, fileFormat: "odt" }],
    ["a bad import id", { ...pending, importId: "x" }],
    ["a bad time", { ...pending, preparedAt: "2026-11-21" }],
    ["a bad revision", { ...pending, baseRevision: "-1" }],
  ])("is unavailable for %s", async (_name, row) => {
    expect(await scripted([[row]]).port.list("t", "d")).toEqual({ status: "unavailable" });
  });
});
