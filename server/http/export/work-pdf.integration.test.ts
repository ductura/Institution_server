import { createHash } from "node:crypto";

import { expect, it, vi } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";
import {
  createWorkPdfChoiceRoute,
  createWorkPdfRoute,
  createWorkPdfWithUncitedRoute,
} from "./index.ts";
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
        if (token === NO_ACCESS) return [{ outcome: null, institution: "demo" }];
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
      // Not a teacher of the assignment either (DAN-1683).
      if (sql.includes("app.origin_work_access("))
        throw Object.assign(new Error("forbidden"), { code: "ZD403" });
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
      if (sql.includes("app.work_export_print_fields(")) {
        expect(args).toEqual(["demo-work", outcome === "submitted" ? "s1" : null]);
        return [{ title: "Demo", mentor: null }];
      }
      // A submitted work prints the time of its stored version.
      if (sql.includes("app.read_work_export(")) return [stored()];
      if (sql.includes("app.work_chosen_citation_style("))
        return [{ outcome: "found", style: "ieee", own: null }];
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
    workCitationStyle: { id: null, family: "ieee", confirmed: true },
    fields: { title: "Demo", mentor: null },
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
      workCitationStyle: { id: null, family: null, confirmed: false },
      printVersion: 1,
      fields: { title: "Demo", mentor: null },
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

/** What the fields "title" and "mentor" of the text print for the work of teacherReader. */
const FIELDS = { title: "Ogledni naslov polja", mentor: "Demo Mentor" };

/** The teacher of the assignment, whom only app.read_work_export knows; `stored` is its row. */
function teacherReader(
  stored: Record<string, unknown>,
  {
    style = "apa",
    after = "s1",
    work = {} as Record<string, unknown> | Error,
    labels = {} as Record<string, string>,
  } = {},
) {
  const sent: string[] = [];
  let looks = 0;
  const withActor: WithActor = (_token, run) =>
    run({
      async query<Row>(sql: string) {
        sent.push(sql);
        const rows = answer(sql);
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  function answer(sql: string): object[] {
    if (sql.includes("read_live_state"))
      return [{ outcome: null, title: null, institution: "Ogledni fakultet", student: null }];
    if (sql.includes("app.origin_work_access(")) {
      if (work instanceof Error) throw work;
      return [{ assignmentId: ASSIGNMENT, isOwner: false, title: "Demo", ...work }];
    }
    if (sql.includes("app.read_work_export(")) return [stored];
    if (sql.includes("app.work_export_rules("))
      return [
        {
          outcome: "submitted",
          submissionId: (looks += 1) === 1 ? "s1" : after,
          source: "click",
          release: null,
          profileId: null,
        },
      ];
    if (sql.includes("app.work_export_print_version(")) return [{ printVersion: 1 }];
    if (sql.includes("app.work_export_print_fields(")) return [FIELDS];
    if (sql.includes("app.work_submission_citation_styles("))
      return [{ assignmentId: ASSIGNMENT, submissionId: after, style, printVersion: 1 }];
    if (sql.includes("app.work_citation_style(")) return [{ style }];
    if (sql.includes("app.work_chosen_citation_style("))
      return [{ outcome: "found", style: null, own: null }];
    expect(sql).toContain("app.work_export_format(");
    return [{ outcome: "found", mode: "free", profileId: null }];
  }
  return { read: readPdfSource(withRefs(withActor, labels)), sent, looks: () => looks };
}
const stored = (body = BODY, kind = "submitted") => ({
  outcome: "found",
  revision: "3",
  kind,
  body,
  savedAt: new Date("2026-12-01T10:00:00.000Z"),
});
const TEACHER = "G".repeat(43);

it("gives the teacher the stored version, without a name", async () => {
  const { read } = teacherReader(stored());
  expect(await read(TEACHER, ASSIGNMENT, "demo-work")).toEqual({
    status: "found",
    kind: "submitted",
    body: BODY,
    title: "Demo",
    institution: "Ogledni fakultet",
    student: "",
    faculty: null,
    citationStyle: "apa",
    workCitationStyle: { id: null, family: null, confirmed: false },
    printVersion: 1,
    fields: FIELDS,
    savedAt: "2026-12-01T10:00:00.000Z",
  });
});

it("asks for the text only for a teacher of this assignment", async () => {
  const refused = Object.assign(new Error("forbidden"), { code: "ZD403" });
  const other = { assignmentId: "00000000-0000-4000-8000-0000000000a2" };
  for (const work of [refused, other, { isOwner: true }, { isOwner: null }]) {
    const { read, sent } = teacherReader(stored(), { work });
    expect(await read(TEACHER, ASSIGNMENT, "demo-work")).toEqual({ status: "not_found" });
    expect(sent.filter((sql) => sql.includes("app.read_work_export("))).toEqual([]);
  }
  const none = teacherReader({ outcome: "not_found" });
  expect(await none.read(TEACHER, ASSIGNMENT, "demo-work")).toEqual({ status: "not_found" });
});

it("gives no file when the work is submitted again between the reads, or a row is malformed", async () => {
  for (const { read } of [
    teacherReader(stored(), { after: "s2" }),
    teacherReader({ ...stored(), body: "" }),
    teacherReader({ ...stored(), revision: "0" }),
    teacherReader(stored(), { work: { title: 7 } }),
    teacherReader(stored(), { work: new Error("secret detail") }),
  ])
    expect(await read(TEACHER, ASSIGNMENT, "demo-work")).toEqual({ status: "unavailable" });
});

it("prints the stored time of a submitted work on every day, and none while names are withheld", async () => {
  const dated = JSON.stringify({
    nodes: [
      {
        children: ["date", "title", "mentor"].map((field) => ({ field, type: "field" })),
        id: "00000000-0000-4000-8000-000000000001",
        type: "paragraph",
      },
    ],
    schemaVersion: 5,
    sources: [],
  });
  const convert = vi.fn(async (_docx: Buffer) => PDF);
  let current = teacherReader(stored(dated)).read;
  const running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://demo.invalid" }),
    routes: [createWorkPdfRoute((...args) => current(...args), convert, undefined)],
  });
  const path = `http://127.0.0.1:${running.port}/api/v1/assignments/${ASSIGNMENT}/works/demo-work/export/pdf`;
  const printed = async (day: string) => {
    vi.setSystemTime(new Date(day));
    const response = await fetch(path, {
      headers: { cookie: `__Host-ductus_session=${TEACHER}` },
    });
    expect(response.status).toBe(200);
    return convert.mock.lastCall![0].toString("utf8");
  };
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    for (const day of ["2027-03-01T08:00:00.000Z", "2027-04-15T08:00:00.000Z"]) {
      const shown = await printed(day);
      for (const value of ["1. 12. 2026.", FIELDS.title, FIELDS.mentor])
        expect(shown).toContain(value);
    }
    // A label stands for the work exactly while the names are withheld.
    const labels = { "0c8a5a52-6f0e-4c57-9d0e-3c1f5f6f7a81": "demo-work" };
    current = teacherReader(stored(dated), { labels }).read;
    const hidden = await printed("2027-03-01T08:00:00.000Z");
    for (const value of ["1. 12. 2026.", FIELDS.title, FIELDS.mentor])
      expect(hidden).not.toContain(value);
    expect(hidden).not.toContain("1. 3. 2027.");
  } finally {
    vi.useRealTimers();
    await running.close();
  }
});

/** The reader of a student's submitted work: the live state and, of read_work_export, a row. */
function ownerReader(storedBody: string) {
  const withActor: WithActor = (_token, run) =>
    run({
      async query<Row>(sql: string) {
        const rows = sql.includes("read_live_state")
          ? [
              {
                outcome: "submitted",
                body: BODY,
                hash: sha(BODY),
                title: "Demo",
                institution: "demo",
                student: "Demo Student",
              },
            ]
          : [stored(storedBody)];
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  const format = async () => async () => ({
    faculty: null,
    citationStyle: "fpzg" as const,
    workCitationStyle: { id: null, family: null, confirmed: false },
    printVersion: 1,
    fields: { title: "Demo", mentor: null },
  });
  return readPdfSource(withRefs(withActor), format);
}

it("gives a submitted work the time of the stored version only when it holds the same text", async () => {
  const same = await ownerReader(BODY)(OWNER, ASSIGNMENT, "demo-work");
  expect(same).toMatchObject({ savedAt: "2026-12-01T10:00:00.000Z" });
  const other = await ownerReader(`${BODY} `)(OWNER, ASSIGNMENT, "demo-work");
  expect(other).toMatchObject({ status: "found" });
  expect(other).not.toHaveProperty("savedAt");
});

it("renders every kind of stored text for the teacher and frees the renderer after a failure", async () => {
  // Versions 2 and 3 also carry the list of sources.
  const text = (version: number) =>
    BODY.replace('"schemaVersion":1', `"schemaVersion":${version},"sources":[]`);
  let current = stored();
  const read = (token: string, assignment: string, document: string) =>
    teacherReader(current).read(token, assignment, document);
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
  const url = `http://127.0.0.1:${running.port}/api/v1/assignments/${ASSIGNMENT}/works/demo-work/export/pdf`;
  const get = () => fetch(url, { headers: { cookie: `__Host-ductus_session=${TEACHER}` } });
  try {
    for (const body of [BODY, text(2), text(3), V5_BODY]) {
      for (const kind of ["saved", "submitted"]) {
        current = stored(body, kind);
        const response = await get();
        expect(response.status, `${body.slice(-40)} ${kind}`).toBe(200);
        expect(await response.json()).toMatchObject({ pdfBase64: PDF.toString("base64") });
      }
    }
    expect(images).toHaveBeenCalledWith(TEACHER, "demo-work");
    expect(convert.mock.lastCall?.[0].includes(PHOTO)).toBe(true);
    // The converter fails, runs out of time or returns too much: 503, and the next request works.
    current = stored();
    for (const message of ["PDF conversion failed", "timeout", "too many bytes"]) {
      convert.mockRejectedValueOnce(new Error(message));
      expect((await get()).status).toBe(503);
      expect((await get()).status).toBe(200);
    }
    // One file at a time, whoever asks.
    let finish = () => {};
    convert.mockImplementationOnce(() => new Promise((resolve) => (finish = () => resolve(PDF))));
    const calls = convert.mock.calls.length;
    const first = get();
    await vi.waitFor(() => expect(convert.mock.calls.length).toBe(calls + 1));
    expect((await get()).status).toBe(503);
    finish();
    expect((await first).status).toBe(200);
    expect((await get()).status).toBe(200);
    current = stored('{"schemaVersion":99}');
    expect((await get()).status).toBe(503);
  } finally {
    await running.close();
  }
});

it("lists the uncited sources the student picked, on a route of its own (ED-POB-106)", async () => {
  const id = "0000000a-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const body = JSON.stringify({
    schemaVersion: 4,
    sources: [
      {
        id,
        type: "book",
        authors: [{ kind: "person", family: "Izmišljeni", given: "Ivo" }],
        year: 2021,
        title: "Nenavedena knjiga",
        place: "Zagreb",
        publisher: "Ogledna naklada",
      },
    ],
    nodes: [
      {
        type: "paragraph",
        id: "00000000-0000-4000-8000-000000000001",
        children: [{ type: "text", text: "Izmišljeni tekst.", marks: [] }],
      },
    ],
  });
  const read = vi.fn(async (token: string): Promise<PdfSource> =>
    token === NO_ACCESS
      ? { status: "not_found" }
      : {
          status: "found",
          kind: "saved",
          body,
          title: "Demo",
          institution: "demo",
          student: "Demo Student",
          faculty: null,
          citationStyle: "apa",
          workCitationStyle: { id: null, family: null, confirmed: false },
          printVersion: 1,
          fields: { title: "Demo", mentor: null },
        },
  );
  const convert = vi.fn(async (_docx: Buffer) => PDF);
  const running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://demo.invalid" }),
    routes: [createWorkPdfRoute(read, convert), createWorkPdfWithUncitedRoute(read, convert)],
  });
  const path = `http://127.0.0.1:${running.port}/api/v1/assignments/${ASSIGNMENT}/works/demo-work/export/pdf`;
  const get = (rest: string, token = OWNER) =>
    fetch(`${path}${rest}`, { headers: { cookie: `__Host-ductus_session=${token}` } });
  try {
    expect((await get("")).status).toBe(200);
    expect(convert.mock.lastCall![0].includes("Nenavedena knjiga")).toBe(false);
    for (const uncited of ["all", id]) {
      expect((await get(`/with-uncited?uncited=${uncited}`)).status).toBe(200);
      expect(convert.mock.lastCall![0].includes("Nenavedena knjiga")).toBe(true);
    }
    const calls = read.mock.calls.length;
    for (const rest of ["", "?uncited=x", "?uncited=all&uncited=all", "?uncited=all&format=pdf"])
      expect((await get(`/with-uncited${rest}`)).status, rest).toBe(422);
    expect(read).toHaveBeenCalledTimes(calls);
    const unknown = "/with-uncited?uncited=0000000c-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    expect((await get(unknown)).status).toBe(422);
    expect((await get(unknown, NO_ACCESS)).status).toBe(404);
    expect(convert).toHaveBeenCalledTimes(3);
  } finally {
    await running.close();
  }
});

it("keeps or leaves out the marker colors of the PDF on the choice route (ED-POB-115)", async () => {
  const body = JSON.stringify({
    schemaVersion: 5,
    sources: [],
    nodes: [
      {
        type: "paragraph",
        id: "00000000-0000-4000-8000-000000000001",
        children: [
          {
            type: "text",
            text: "Izmišljeni tekst.",
            marks: [{ type: "highlight", color: "#ffee00" }],
          },
        ],
      },
    ],
  });
  const read = vi.fn(async (): Promise<PdfSource> => ({
    status: "found",
    kind: "saved",
    body,
    title: "Demo",
    institution: "demo",
    student: "Demo Student",
    faculty: null,
    citationStyle: "apa",
    printVersion: 1,
    fields: { title: "Demo", mentor: null },
    workCitationStyle: { id: null, family: null, confirmed: false },
  }));
  const convert = vi.fn(async (_docx: Buffer) => PDF);
  const running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://demo.invalid" }),
    routes: [createWorkPdfRoute(read, convert), createWorkPdfChoiceRoute(read, convert)],
  });
  const path = `http://127.0.0.1:${running.port}/api/v1/assignments/${ASSIGNMENT}/works/demo-work/export/pdf`;
  const marked = async (rest: string) => {
    const answer = await fetch(`${path}${rest}`, {
      headers: { cookie: `__Host-ductus_session=${OWNER}` },
    });
    expect(answer.status, rest).toBe(200);
    return convert.mock.lastCall![0].includes('w:fill="ffee00"');
  };
  try {
    expect(await marked("")).toBe(true);
    expect(await marked("/choice")).toBe(true);
    expect(await marked("/choice?highlights=keep")).toBe(true);
    expect(await marked("/choice?highlights=none")).toBe(false);
    const calls = read.mock.calls.length;
    for (const rest of ["?highlights=no", "?format=pdf"]) {
      const answer = await fetch(`${path}/choice${rest}`, {
        headers: { cookie: `__Host-ductus_session=${OWNER}` },
      });
      expect(answer.status, rest).toBe(422);
    }
    expect(read).toHaveBeenCalledTimes(calls);
  } finally {
    await running.close();
  }
});

it("keeps the hash of a PDF issued from the submitted text, and only of that (R-94)", async () => {
  const found = {
    status: "found",
    body: BODY,
    title: "Demo",
    institution: "demo",
    student: "",
    faculty: null,
    citationStyle: "fpzg",
    workCitationStyle: { id: null, family: null, confirmed: false },
    fields: { title: "Demo", mentor: null },
    printVersion: 1,
  } as const;
  const read = vi.fn(async (token: string): Promise<PdfSource> => {
    if (token === STALE) return { ...found, kind: "submitted", hash: sha("drugi tekst") };
    return { ...found, kind: token === OWNER ? "saved" : "submitted", hash: sha(BODY) };
  });
  const issued = vi.fn(async (token: string) => {
    if (token === ENDED) throw new Error("izmišljeni kvar baze");
  });
  const running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://demo.invalid" }),
    routes: [createWorkPdfRoute, createWorkPdfWithUncitedRoute, createWorkPdfChoiceRoute].map(
      (create) => create(read, async () => PDF, undefined, issued),
    ),
  });
  const get = (token: string, tail = "") =>
    fetch(
      `http://127.0.0.1:${running.port}/api/v1/assignments/${ASSIGNMENT}/works/demo-work/export/pdf${tail}`,
      { headers: { cookie: `__Host-ductus_session=${token}` } },
    );
  try {
    expect((await get(OWNER)).status).toBe(200);
    expect((await get(STALE)).status).toBe(503);
    expect(issued).not.toHaveBeenCalled();
    for (const tail of ["", "/with-uncited?uncited=all", "/choice?highlights=none"]) {
      expect((await get(MENTOR, tail)).status).toBe(200);
      expect(issued).toHaveBeenLastCalledWith(MENTOR, "demo-work", sha(BODY), sha(PDF));
    }
    expect(issued).toHaveBeenCalledTimes(3);
    // The record is not a condition of the download.
    const kept = await get(ENDED);
    expect(kept.status).toBe(200);
    expect(await kept.json()).toMatchObject({ outputSha256: sha(PDF) });
  } finally {
    await running.close();
  }
});

it("names only the owner's PDF from the print fields on all three successful routes", async () => {
  const read = async (token: string): Promise<PdfSource> =>
    token === NO_ACCESS
      ? { status: "not_found" }
      : {
          status: "found",
          kind: "saved",
          body: BODY,
          title: "Zadatak",
          institution: "demo",
          student: "",
          faculty: null,
          citationStyle: "fpzg",
          workCitationStyle: { id: null, family: null, confirmed: false },
          fields: { title: "Čitanje / i pisanje", mentor: null },
          printVersion: 1,
        };
  const owner = vi.fn(async (token: string, document: string) => {
    if (token === ENDED) throw new Error("izmišljeni kvar baze");
    if (token !== OWNER || document !== "demo-work") return null;
    return { author: "Ana Anić", year: 2027, workType: "essay" as const };
  });
  const running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://demo.invalid" }),
    routes: [createWorkPdfRoute, createWorkPdfWithUncitedRoute, createWorkPdfChoiceRoute].map(
      (create) => create(read, async () => PDF, undefined, undefined, owner),
    ),
  });
  const get = (token: string, tail = "") =>
    fetch(
      `http://127.0.0.1:${running.port}/api/v1/assignments/${ASSIGNMENT}/works/demo-work/export/pdf${tail}`,
      { headers: { cookie: `__Host-ductus_session=${token}` } },
    );
  try {
    const refused = await get(NO_ACCESS);
    expect(refused.status).toBe(404);
    expect(refused.headers.has("x-export-filename")).toBe(false);
    expect(owner).not.toHaveBeenCalled();
    for (const tail of ["", "/with-uncited?uncited=all", "/choice?highlights=none"]) {
      for (const token of [OWNER, MENTOR, ENDED]) {
        const response = await get(token, tail);
        expect(response.status).toBe(200);
        expect(owner).toHaveBeenLastCalledWith(token, "demo-work");
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(response.headers.get("x-export-filename")).toBe(
          token === OWNER
            ? encodeURIComponent("Ana-Anić_2027_esej_Čitanje-i-pisanje.pdf")
            : "rad.pdf",
        );
        expect(await response.json()).toMatchObject({
          filename: "rad.pdf",
          pdfBase64: PDF.toString("base64"),
          outputSha256: sha(PDF),
        });
      }
    }
  } finally {
    await running.close();
  }
});
