import { createHash } from "node:crypto";

import { expect, it, vi } from "vitest";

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
const NO_ACCESS = "C".repeat(43);
const ENDED = "D".repeat(43);

// Exercise the same faculty reader and catalogue as the student's format-rules route.
function sourceReader(choice: object, outcome = "state", profile: string | null = "efzg-zavrsni") {
  const query = vi.fn(
    (token: string | null | undefined, sql: string, args?: readonly unknown[]) => {
      if (sql.includes("read_live_state")) {
        expect(args).toEqual([ASSIGNMENT, "demo-work"]);
        if (token === NO_ACCESS) return [{ outcome: null }];
        return [
          {
            outcome,
            owner: token === OWNER,
            body: BODY,
            hash: sha(BODY),
            title: "Demo",
            institution: "demo",
            student: "Demo Student",
          },
        ];
      }
      expect(token).toBe(OWNER);
      if (sql.includes("read_institution_values"))
        return profile === null ? [] : [{ key: "lekta.profile", value: profile }];
      expect(args).toEqual([ASSIGNMENT]);
      if (sql.includes("student_workspace")) return [{}];
      if (sql.includes("work_rules_choice_of")) {
        if (choice instanceof Error) throw choice;
        return [choice];
      }
      throw new Error("Unexpected query");
    },
  );
  const withActor: WithActor = (token, run) =>
    run({
      async query<Row>(sql: string, args?: readonly unknown[]) {
        const rows = query(token, sql, args);
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  return { read: readPdfSource(withActor), query };
}

it("uses the owner's assignment profile for saved and submitted work", async () => {
  const unit = sourceReader({ mode: "unit", profileId: null });
  expect(await unit.read(OWNER, ASSIGNMENT, "demo-work")).toMatchObject({
    status: "found",
    kind: "saved",
    faculty: { profileId: "efzg-zavrsni" },
  });
  const other = sourceReader({ mode: "other", profileId: "agr-diplomski" }, "submitted");
  expect(await other.read(OWNER, ASSIGNMENT, "demo-work")).toMatchObject({
    status: "found",
    kind: "submitted",
    faculty: { profileId: "agr-diplomski" },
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

it("never looks up a student's profile for a mentor, a denied request or an empty work", async () => {
  const { read, query } = sourceReader({ mode: "unit", profileId: null });
  const mentor = await read(MENTOR, ASSIGNMENT, "demo-work");
  expect(mentor).toMatchObject({ status: "found", body: BODY });
  expect(mentor).not.toHaveProperty("faculty");
  expect(await read(NO_ACCESS, ASSIGNMENT, "demo-work")).toEqual({ status: "not_found" });
  expect(query).toHaveBeenCalledTimes(2);
  const empty = sourceReader({ mode: "unit", profileId: null }, "empty");
  expect(await empty.read(OWNER, ASSIGNMENT, "demo-work")).toEqual({ status: "not_found" });
  expect(empty.query).toHaveBeenCalledTimes(1);
});

it("stops export without leaking an error when the owner's rules cannot be read", async () => {
  const { read } = sourceReader(new Error("secret detail"));
  expect(await read(OWNER, ASSIGNMENT, "demo-work")).toEqual({ status: "unavailable" });
});

it("downloads a private PDF and same-snapshot DOCX only after the reader authorizes the request", async () => {
  const read = vi.fn(async (token: string): Promise<PdfSource> => {
    if (token === ENDED) return { status: "unauthorized" };
    if (![OWNER, MENTOR].includes(token)) return { status: "not_found" };
    return {
      status: "found",
      kind: "saved",
      body: BODY,
      hash: sha(BODY),
      title: "Demo",
      institution: "demo",
      student: "Demo Student",
      ...(token === OWNER ? { faculty: null } : {}),
    };
  });
  const convert = vi.fn(async (_docx: Buffer) => PDF);
  const running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://demo.invalid" }),
    routes: [createWorkPdfRoute(read, convert)],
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
    expect(convert).not.toHaveBeenCalled();
    for (const token of [OWNER, MENTOR]) {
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
    }
  } finally {
    await running.close();
  }
});
