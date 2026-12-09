// SIG-OTPORNOST-SRV: what a CSP report keeps (two closed codes), what it
// never keeps (address, sample, policy), and the per-minute cap of its lines.
// All values are invented.
import { describe, expect, it } from "vitest";

import { CSP_REPORT_DIRECTIVES } from "../contracts/index.ts";
import { checkEvent, EVENT_CATALOG } from "../log/index.ts";

import { cspDirectiveCode, violationsOfReports, violationsOfReportUri } from "./csp-reports.ts";

describe("a Reporting API body", () => {
  it("keeps the directive and the disposition of each csp-violation", () => {
    expect(
      violationsOfReports([
        {
          type: "csp-violation",
          url: "https://ductura.example.invalid/zadaci?tajna=1",
          body: {
            effectiveDirective: "script-src-elem",
            disposition: "report",
            blockedURL: "https://drugo.example.invalid/x.js",
            sample: "izmisljeni tekst",
          },
        },
        { type: "csp-violation", body: { effectiveDirective: "img-src", disposition: "enforce" } },
      ]),
    ).toEqual([
      { directive: "script_src_elem", disposition: "report" },
      { directive: "img_src", disposition: "enforce" },
    ]);
  });

  it.each([
    ["not an array", { type: "csp-violation", body: {} }],
    ["another report type", [{ type: "deprecation", body: { effectiveDirective: "img-src" } }]],
    ["no body", [{ type: "csp-violation" }]],
    ["a body that is a string", [{ type: "csp-violation", body: "img-src" }]],
    ["null", null],
  ])("finds no violation in %s", (_name, value) => {
    expect(violationsOfReports(value)).toEqual([]);
  });

  it("reads at most 100 reports of one body", () => {
    const one = { type: "csp-violation", body: { effectiveDirective: "img-src" } };
    expect(violationsOfReports(Array.from({ length: 250 }, () => one))).toHaveLength(100);
  });

  it.each([
    ["an unknown directive", "navigate-to"],
    ["another case", "Script-Src"],
    ["an address", "https://drugo.example.invalid/"],
    ["a number", 7],
    ["__proto__", "__proto__"],
  ])("files %s under other", (_name, effectiveDirective) => {
    const [found] = violationsOfReports([
      { type: "csp-violation", body: { effectiveDirective, disposition: "kept" } },
    ]);
    expect(found).toEqual({ directive: "other", disposition: "other" });
  });
});

describe("a report-uri body", () => {
  it("prefers effective-directive and cuts the source list of violated-directive", () => {
    expect(
      violationsOfReportUri({
        "csp-report": {
          "effective-directive": "style-src-attr",
          "violated-directive": "style-src 'self'",
          disposition: "enforce",
        },
      }),
    ).toEqual([{ directive: "style_src_attr", disposition: "enforce" }]);
    expect(
      violationsOfReportUri({ "csp-report": { "violated-directive": "img-src 'self' data:" } }),
    ).toEqual([{ directive: "img_src", disposition: "other" }]);
  });

  it.each([
    ["an array", [{ "csp-report": {} }]],
    ["no csp-report", { izmisljeno: true }],
    ["a csp-report that is a string", { "csp-report": "img-src" }],
  ])("finds no violation in %s", (_name, value) => {
    expect(violationsOfReportUri(value)).toEqual([]);
  });
});

describe("the log line", () => {
  it("has the lists of the log catalog, so every line is a valid event", () => {
    const fields = EVENT_CATALOG["csp.violation_reported"].fields;
    expect(fields.directive).toEqual({
      kind: "code",
      values: [...CSP_REPORT_DIRECTIVES.map(cspDirectiveCode), "other"],
    });
    expect(fields.disposition).toEqual({ kind: "code", values: ["enforce", "report", "other"] });
    expect(Object.keys(fields).sort()).toEqual(["directive", "disposition"]);
  });

  it("is a catalog event for every directive", () => {
    for (const directive of [...CSP_REPORT_DIRECTIVES.map(cspDirectiveCode), "other"]) {
      expect(
        checkEvent({
          time: "2026-12-09T08:00:00.000Z",
          event: "csp.violation_reported",
          requestId: "00000000-0000-4000-8000-000000000000",
          accountKind: "anonymous",
          fields: { directive, disposition: "report" },
        }),
      ).toMatchObject({ ok: true });
    }
  });
});
