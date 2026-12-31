import { describe, expect, it } from "vitest";

import { validateDocumentV5 } from "./validate-v4.ts";

const source = { tableId: "33333333-3333-4333-8333-333333333333", tableSha256: "a".repeat(64) };
const check = (chartSource: object) =>
  validateDocumentV5({
    schemaVersion: 5,
    sources: [],
    nodes: [
      {
        type: "image",
        id: "11111111-1111-4111-8111-111111111111",
        attachmentId: "22222222-2222-4222-8222-222222222222",
        attachmentSha256: "b".repeat(64),
        widthPercent: 50,
        align: "center",
        landscape: false,
        chartSource: { ...source, ...chartSource },
      },
    ],
  });

describe("chartSource error columns and regression (ED-POB-140)", () => {
  it.each([
    { kind: "bar", errorColumns: [2] },
    { kind: "line", errorColumns: [3, 1] },
    { kind: "scatter", errorColumns: [2], regression: "linear" },
  ])("keeps %o", (extra) => {
    const result = check(extra);
    expect(result).toMatchObject({ ok: true, doc: { nodes: [{ chartSource: extra }] } });
  });

  it.each([
    { kind: "pie", errorColumns: [1] },
    { kind: "bar", errorColumns: [] },
    { kind: "bar", errorColumns: [-1] },
    { kind: "bar", errorColumns: [1.5] },
    { kind: "bar", errorColumns: [1, 1] },
    { kind: "bar", errorColumns: 1 },
    { kind: "line", regression: "linear" },
    { kind: "scatter", regression: "cubic" },
  ])("refuses %o", (extra) => {
    expect(check(extra)).toMatchObject({
      ok: false,
      errors: [{ path: "$.nodes[0].chartSource", code: "IMAGE_CHART_SOURCE_INVALID" }],
    });
  });
});
