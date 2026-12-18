// PRILOG-CRTEZ-VERZIJE: every stored upload writes one catalog record. The
// record the routes build must pass the real log writer, or the write would
// fail silently behind the fire-and-forget call.
import { describe, expect, it } from "vitest";

import { createLogWriter, type LogStore } from "../../log/index.ts";

import { drawingUploadedRecord } from "./index.ts";

const REQUEST_ID = "3f2a7c1e-9b4d-4e8a-a1c2-0d5e6f708192";

function memoryStore(): LogStore & { rows: { kind: string; payload: unknown }[] } {
  const rows: { kind: string; payload: unknown }[] = [];
  return {
    rows,
    append: (kind, payload) => {
      rows.push({ kind, payload: JSON.parse(JSON.stringify(payload)) as unknown });
      return Promise.resolve();
    },
  };
}

describe("drawingUploadedRecord", () => {
  it.each([
    { format: "dwg", hasDisplay: true, newDrawing: true, created: true },
    { format: "png", hasDisplay: false, newDrawing: false, created: false },
  ] as const)("passes the log writer and is stored as built (%j)", async (uploaded) => {
    const store = memoryStore();
    const lines: string[] = [];
    const write = createLogWriter({
      store,
      routes: new Set<string>(),
      fallback: (level, event) => {
        lines.push(`${level} ${event}`);
      },
    });
    const record = drawingUploadedRecord(REQUEST_ID, uploaded, new Date(Date.UTC(2026, 11, 19)));
    expect(await write(record)).toEqual({ ok: true, value: record });
    expect(store.rows).toEqual([{ kind: "attachment.drawing_uploaded", payload: record }]);
    expect(lines).toEqual([]);
  });
});
