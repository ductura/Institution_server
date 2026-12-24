import { createHash } from "node:crypto";

import { expect, it, vi } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";
import { createWorkPdfRoute } from "./index.ts";
import { readPdfSource, type PdfSource } from "./read-source.ts";

const ASSIGNMENT = "00000000-0000-4000-8000-0000000000a1";
const BODY =
  '{"nodes":[{"children":[{"marks":[],"text":"Izmišljeni tekst rada.","type":"text"}],"id":"00000000-0000-4000-8000-000000000001","type":"paragraph"}],"schemaVersion":1}';
const PDF = Buffer.from("%PDF-1.7\n%%EOF");
const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const OWNER = "A".repeat(43);
const MENTOR = "B".repeat(43);
const V5_OWNER = "E".repeat(43);
const STALE = "F".repeat(43);
const PHOTO_ID = "00000000-0000-4000-8000-000000000050";
const PHOTO = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const V5_BODY =
  '{"nodes":[{"align":"center","children":[{"marks":["strike"],"text":"Pokusni odlomak","type":"text"}],"id":"00000000-0000-4000-8000-000000000001","indent":2,"type":"paragraph"},{"align":"center","attachmentId":"' +
  PHOTO_ID +
  '","attachmentSha256":"' +
  sha(PHOTO) +
  '","id":"00000000-0000-4000-8000-000000000002","landscape":false,"type":"image","widthPercent":50}],"schemaVersion":5,"sources":[]}';
const NO_ACCESS = "C".repeat(43);
const ENDED = "D".repeat(43);

// Exercise the same faculty reader and catalogue as the student's format-rules route.
function sourceReader(
  choice: { mode: string; profileId: string | null } | Error,
  outcome = "state",
  profile: string | null = "efzg-zavrsni",
  refs: { labels?: Record<string, string>; withheld?: boolean } = {},
) {
  const query = vi.fn(
    (token: string | null | undefined, sql: string, args?: readonly unknown[]) => {
      if (sql.includes("read_live_state")) {
        expect(args).toEqual([ASSIGNMENT, "demo-work"]);
        if (token === NO_ACCESS) return [{ outcome: null }];
        return [
          {
            outcome,

            body: BODY,
            hash: sha(BODY),
            title: "Demo",
            institution: "demo",
            student: "Demo Student",
          },
        ];
      }
      // LEKTA-PRAVILA-PRI-PREDAJI: the submitted work recorded the profile it follows; the rules
      // of releases are in submitted-rules.pg.integration.test.ts.
      if (sql.includes("app.work_export_rules(")) {
        expect(args).toEqual(["demo-work", null]);
        return outcome === "submitted" && !(choice instanceof Error)
          ? [
              {
                outcome: "submitted",
                submissionId: "s1",
                source: "click",
                release: null,
                profileId: choice.profileId,
              },
            ]
          : [{ outcome: "none" }];
      }
      if (sql.includes("app.work_export_print_version(")) {
        expect(args).toEqual(["demo-work", "s1"]);
        return [{ printVersion: 1 }];
      }
      expect(args).toEqual(["demo-work"]);
      // The style of the citations, as a teacher reads it; the student's is in format.test.ts.
      if (sql.includes("app.work_submission_citation_styles("))
        return [{ assignmentId: ASSIGNMENT, submissionId: "s1", style: "apa", printVersion: 1 }];
      if (sql.includes("app.work_citation_style(")) return [{ style: "ieee" }];
      expect(sql).toContain("app.work_export_format(");
      if (choice instanceof Error) throw choice;
      return [
        {
          outcome: "found",
          mode: choice.mode,
          profileId: choice.mode === "unit" ? profile : choice.profileId,
        },
      ];
    },
  );
  const withActor: WithActor = (token, run) =>
    run({
      async query<Row>(sql: string, args?: readonly unknown[]) {
        const rows = query(token, sql, args);
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  return { read: readPdfSource(withRefs(withActor, refs.labels, refs.withheld)), query };
}

it("uses the owner's assignment profile for saved and submitted work", async () => {
  const unit = sourceReader({ mode: "unit", profileId: null });
  expect(await unit.read(OWNER, ASSIGNMENT, "demo-work")).toMatchObject({
    status: "found",
    kind: "saved",
    faculty: { profileId: "efzg-zavrsni" },
    citationStyle: "ieee",
  });
  const other = sourceReader({ mode: "other", profileId: "agr-diplomski" }, "submitted");
  expect(await other.read(OWNER, ASSIGNMENT, "demo-work")).toMatchObject({
    status: "found",
    kind: "submitted",
    faculty: { profileId: "agr-diplomski" },
    citationStyle: "apa",
  });
});

it("reads the work a label stands for and leaves the name off its pages", async () => {
  const label = "0c8a5a52-6f0e-4c57-9d0e-3c1f5f6f7a81";
  const choice = { mode: "unit", profileId: null };
  const refs = { labels: { [label]: "demo-work" }, withheld: true };
  const hidden = sourceReader(choice, "state", null, refs);
  expect(await hidden.read(MENTOR, ASSIGNMENT, label)).toMatchObject({
    status: "found",
    body: BODY,
    student: "",
  });
  const shown = sourceReader(choice);
  expect(await shown.read(MENTOR, ASSIGNMENT, "demo-work")).toMatchObject({
    student: "Demo Student",
  });
});

it("uses the editor defaults for free writing and institutions without a profile", async () => {
  const free = sourceReader({ mode: "free", profileId: null });
  const unset = sourceReader({ mode: "unit", profileId: null }, "state", null);
  for (const { read } of [free, unset]) {
    expect(await read(OWNER, ASSIGNMENT, "demo-work")).toMatchObject({
      status: "found",
      body: BODY,
      faculty: null,
    });
  }
});

it("uses the same rules for mentors, with no lookup for denied or empty work", async () => {
  const { read, query } = sourceReader({ mode: "unit", profileId: null });
  const mentor = await read(MENTOR, ASSIGNMENT, "demo-work");
  expect(mentor).toMatchObject({ status: "found", body: BODY });
  expect(mentor).toMatchObject({ faculty: { profileId: "efzg-zavrsni" } });
  expect(await read(NO_ACCESS, ASSIGNMENT, "demo-work")).toEqual({ status: "not_found" });
  const lookups = (calls: typeof query) =>
    calls.mock.calls.filter(([, sql]) => sql.includes("app.work_export_format(")).length;
  expect(lookups(query)).toBe(1);
  const empty = sourceReader({ mode: "unit", profileId: null }, "empty");
  expect(await empty.read(OWNER, ASSIGNMENT, "demo-work")).toEqual({ status: "not_found" });
  expect(lookups(empty.query)).toBe(0);
});

it("stops export without leaking an error when the owner's rules cannot be read", async () => {
  const { read } = sourceReader(new Error("secret detail"));
  expect(await read(OWNER, ASSIGNMENT, "demo-work")).toEqual({ status: "unavailable" });
});

it("downloads a private PDF and same-snapshot DOCX only after the reader authorizes the request", async () => {
  const read = vi.fn(async (token: string): Promise<PdfSource> => {
    if (token === ENDED) return { status: "unauthorized" };
    if (![OWNER, MENTOR, V5_OWNER, STALE].includes(token)) return { status: "not_found" };
    const body = token === V5_OWNER || token === STALE ? V5_BODY : BODY;
    return {
      status: "found",
      kind: "saved",
      body,
      hash: token === STALE ? sha(BODY) : sha(body),
      title: "Demo",
      institution: "demo",
      student: "Demo Student",
      faculty: null,
      citationStyle: "fpzg",
    };
  });
  const convert = vi.fn(async (_docx: Buffer) => PDF);
  const load = vi.fn(async () => new Map([[PHOTO_ID, { bytes: PHOTO }]]));
  const images = vi.fn(() => load);
  const running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://demo.invalid" }),
    routes: [createWorkPdfRoute(read, convert, images)],
  });
  const path = `http://127.0.0.1:${running.port}/api/v1/assignments/${ASSIGNMENT}/works/demo-work/export/pdf`;
  const cookie = (token: string) => `__Host-ductus_session=${token}`;
  const get = (token: string) => fetch(path, { headers: { cookie: cookie(token) } });
  try {
    expect((await fetch(path)).status).toBe(401);
    expect(
      (await fetch(path, { headers: { cookie: cookie(OWNER), "sec-fetch-site": "cross-site" } }))
        .status,
    ).toBe(403);
    expect(read).not.toHaveBeenCalled();
    expect((await get(NO_ACCESS)).status).toBe(404);
    expect((await get(ENDED)).status).toBe(401);
    expect((await get(STALE)).status).toBe(503);
    expect(images).not.toHaveBeenCalled();
    expect(convert).not.toHaveBeenCalled();
    for (const token of [OWNER, MENTOR, V5_OWNER]) {
      const response = await get(token);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toMatchObject({
        format: "pdf",
        reportHash: null,
        outputSha256: sha(PDF),
        pdfBase64: PDF.toString("base64"),
        noticeKey: "workExport.plainPdf",
        docxBase64: convert.mock.lastCall?.[0].toString("base64"),
      });
      expect(read).toHaveBeenLastCalledWith(token, ASSIGNMENT, "demo-work");
      if (token === V5_OWNER) {
        expect(images).toHaveBeenLastCalledWith(token, "demo-work");
        expect(load).toHaveBeenCalledExactlyOnceWith([{ id: PHOTO_ID, sha256: sha(PHOTO) }]);
        expect(convert.mock.lastCall?.[0].includes(PHOTO)).toBe(true);
        expect(convert.mock.lastCall?.[0].toString("utf8")).toContain("<w:strike");
      }
    }
  } finally {
    await running.close();
  }
});
