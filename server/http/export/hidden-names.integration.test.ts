// What every export of a work prints for a teacher, over one fake database: while the names are
// shown the fields give the day the work was handed in, its title and its mentor, and while they are
// withheld no export gives any of them, the name of the student or the id of the work. One list of exports, so
// a new one is added here and held to the same. Every value is invented.
import { expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import { merlinHr } from "../../../locales/index.ts";
import {
  createWorkExportFormatReader,
  createWorkExportReader,
  type SubmittedWorkSource,
  type WithActor,
} from "../../database/index.ts";
import { createMerlinRosterReader } from "../../downloads/index.ts";
import { hashSessionToken } from "../../session/index.ts";
import { createCloudSessionStore } from "../cloud-import/index.ts";
import { createGdocsRoutes } from "../gdocs/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";
import {
  createWorkExportChoiceRoute,
  createWorkExportOdtRoute,
  createWorkExportRoute,
  createWorkExportTextRoute,
  createWorkExportWithUncitedRoute,
} from "../work-export/index.ts";
import { createWorkPdfRoute } from "./index.ts";
import { readPdfSource } from "./read-source.ts";

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "H".repeat(43);
const ASSIGNMENT = "00000000-0000-4000-8000-0000000000a1";
const WORK = "00000000-0000-4000-8000-0000000000d1";
const LABEL = "0c8a5a52-6f0e-4c57-9d0e-3c1f5f6f7a81";
const STUDENT = "00000000-0000-4000-8000-0000000000e1";
const SAVED = "2026-12-01T10:00:00.000Z";
const DAY = "1. 12. 2026.";
const FIELDS = { title: "Ogledni naslov polja", mentor: "Ogledni Mentor" };
/** What the fields of the text print while the names are shown. */
const PRINTED = [DAY, FIELDS.title, FIELDS.mentor];
const TEXT = "Ogledni odlomak rada.";
/** In the canonical order of the keys, which the package checks. */
const BODY = JSON.stringify({
  nodes: [
    {
      children: [
        { marks: [], text: TEXT, type: "text" },
        { field: "date", type: "field" },
        { field: "title", type: "field" },
        { field: "mentor", type: "field" },
      ],
      id: "00000000-0000-4000-8000-000000000001",
      type: "paragraph",
    },
  ],
  schemaVersion: 5,
  sources: [],
});
/** What may say whose work it is. */
const IDENTIFYING = [...PRINTED, "2026-12-01", "Ogledna", "Studentica", WORK, STUDENT];

/** The submitted work of one student, as the database gives it to the teacher of the assignment. */
function database(withheld: boolean): WithActor {
  const answer = (sql: string): object[] => {
    if (sql.includes("read_live_state"))
      return [{ outcome: null, title: null, institution: "Ogledni fakultet", student: null }];
    if (sql.includes("app.origin_work_access("))
      return [{ assignmentId: ASSIGNMENT, isOwner: false, title: "Demo" }];
    if (sql.includes("app.read_work_export("))
      return [
        {
          outcome: "found",
          revision: "3",
          kind: "submitted",
          body: BODY,
          savedAt: new Date(SAVED),
        },
      ];
    if (sql.includes("app.work_export_rules("))
      return [
        {
          outcome: "submitted",
          submissionId: "s1",
          source: "click",
          release: null,
          profileId: null,
        },
      ];
    if (sql.includes("app.work_export_print_version(")) return [{ printVersion: 1 }];
    if (sql.includes("app.work_export_print_fields(")) return [FIELDS];
    if (sql.includes("app.work_submission_citation_styles("))
      return [{ assignmentId: ASSIGNMENT, submissionId: "s1", style: "apa", printVersion: 1 }];
    if (sql.includes("app.work_chosen_citation_style("))
      return [{ outcome: "found", style: null, own: null }];
    if (sql.includes("app.work_citation_style(")) return [{ style: "apa" }];
    expect(sql).toContain("app.work_export_format(");
    return [{ outcome: "found", mode: "free", profileId: null }];
  };
  const withActor: WithActor = (_token, run) =>
    run({
      async query<Row>(sql: string) {
        const rows = answer(sql);
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  return withRefs(withActor, withheld ? { [LABEL]: WORK } : {}, withheld);
}

/** The files of the package of the assignment, with their names and rows. */
async function packageOf(withheld: boolean): Promise<string> {
  const source: SubmittedWorkSource = {
    studentId: STUDENT,
    shownId: withheld ? LABEL : STUDENT,
    familyName: withheld ? null : "Ogledna",
    givenName: withheld ? null : "Studentica",
    work: {
      documentId: WORK,
      submitted: true,
      revision: 3,
      body: BODY,
      submission: { requestedMinute: SAVED, citationStyle: "apa", printVersion: 1, fields: FIELDS },
    },
  };
  const submission = {
    studentId: STUDENT,
    documentId: WORK,
    submitted: true,
    revision: 3,
    requestedMinute: SAVED,
    afterDeadline: false,
  };
  const read = await createMerlinRosterReader({
    extensions: async () => ({ status: "read", extensions: [] }),
    submissions: async () => ({ status: "ok", submissions: new Map([[ASSIGNMENT, [submission]]]) }),
    works: async () => ({ status: "read", students: [source], withheld }),
    labels: merlinHr,
  })(TOKEN, ASSIGNMENT);
  if (read.status !== "read") throw new Error(read.status);
  const { rows, files } = read.roster;
  return [
    JSON.stringify(rows),
    ...files.flatMap(({ name, bytes }) => [name, Buffer.from(bytes).toString("utf8")]),
  ].join("\n");
}

/** Everything each export gives out, by its name. */
async function exportsOf(withheld: boolean): Promise<Map<string, string>> {
  const withActor = database(withheld);
  const read = createWorkExportReader(withActor);
  const format = createWorkExportFormatReader(withActor);
  const store = createCloudSessionStore();
  const now = Date.now();
  store.putToken(hashSessionToken(TOKEN).toString("hex"), "google", "t", now + 60_000, now);
  const sent = { pdf: "", gdocs: "" };
  const running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: [
      createWorkExportRoute(read, format),
      createWorkExportWithUncitedRoute(read, format),
      createWorkExportChoiceRoute(read, format),
      createWorkExportOdtRoute(read, format),
      createWorkExportTextRoute(read),
      createWorkPdfRoute(readPdfSource(withActor), async (docx) => {
        sent.pdf = docx.toString("utf8");
        return Buffer.from("%PDF-1.7\n%%EOF");
      }),
      ...createGdocsRoutes({
        enabled: true,
        actors: {
          currentActorWithInstitution: async () => ({
            userId: "u1",
            institutionId: "i1",
            institutionSlug: "demo",
          }),
        },
        sources: { isOn: () => true },
        drive: { enabled: () => true, authorizationUrl: () => "" },
        store,
        read,
        format,
        upload: async (_token, name, docx) => {
          sent.gdocs = `${name}\n${Buffer.from(docx).toString("utf8")}`;
          return { ok: true, fileId: "f1", documentUrl: "https://docs.google.com/document/d/f1" };
        },
        appOrigin: ORIGIN,
      }),
    ],
  });
  const work = withheld ? LABEL : WORK;
  const ask = async (path: string, body?: object): Promise<string> => {
    const response = await fetch(`http://127.0.0.1:${running.port}/api/v1${path}`, {
      headers: {
        cookie: `__Host-ductus_session=${TOKEN}`,
        ...(body && { origin: ORIGIN, "content-type": "application/json" }),
      },
      ...(body && { method: "POST", body: JSON.stringify(body) }),
    });
    const bytes = Buffer.from(await response.arrayBuffer()).toString("utf8");
    expect([path, response.status]).toEqual([path, 200]);
    return `${response.headers.get("content-disposition")}\n${bytes}`;
  };
  try {
    return new Map([
      ["word", await ask(`/works/${work}/export?format=docx`)],
      ["word with uncited", await ask(`/works/${work}/export/with-uncited?uncited=all`)],
      ["word choice", await ask(`/works/${work}/export/choice?highlights=none`)],
      ["odt", await ask(`/works/${work}/export/odt`)],
      ["text", await ask(`/works/${work}/export/text`)],
      ["pdf", (await ask(`/assignments/${ASSIGNMENT}/works/${work}/export/pdf`)) + sent.pdf],
      ["google", (await ask(`/works/${work}/gdocs-export`, {})) + sent.gdocs],
      ["package", await packageOf(withheld)],
    ]);
  } finally {
    await running.close();
  }
}

it("gives the day, the title and the mentor in every export while the names are shown", async () => {
  for (const [name, text] of await exportsOf(false)) {
    expect(text.includes(TEXT), name).toBe(true);
    // The plain text knows none of them.
    expect(
      PRINTED.filter((value) => text.includes(value)),
      name,
    ).toEqual(name === "text" ? [] : PRINTED);
  }
});

it("gives nothing that says whose work it is in any export while they are withheld", async () => {
  const all = await exportsOf(true);
  expect(all.size).toBe(8);
  for (const [name, text] of all) {
    expect(text.includes(TEXT), name).toBe(true);
    expect(
      IDENTIFYING.filter((value) => text.includes(value)),
      name,
    ).toEqual([]);
  }
});
