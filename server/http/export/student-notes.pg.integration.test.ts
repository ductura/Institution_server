// ED-NOV-14: the student's own notes never leave with the work. Every private note
// the product keeps (the note to herself, the note on a version, the notes of a
// source, the note for the interview) is written through its real RPC with a text and
// a link; then Word, ODT, PDF, the Google document, the submission package and the
// submitted text the teacher reads hold the work and none of them. Against the
// migrated database; every person, text and link is invented.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { receiptPdfHr } from "../../../locales/index.ts";
import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import {
  PAYLOAD,
  sourceOf,
  SUBMISSION_ID,
  unzipStored,
} from "../../../test-support/portable-record/index.ts";
import {
  createLiveStates,
  createPortableRecordReader,
  createRevisionPoint,
  createTeacherSubmittedVersion,
  createVersionNotes,
  createWorkExportFormatReader,
  createWorkExportReader,
  type WithActor,
} from "../../database/index.ts";
import { buildSubmissionPackage } from "../../downloads/index.ts";
import {
  cloudDriveConfigOf,
  createCloudDrive,
  institutionImportSourcesOf,
} from "../../external/cloud-drive/index.ts";
import { createCloudSessionStore } from "../cloud-import/index.ts";
import {
  createDatabases,
  createGdocsRoutes,
  createLayers,
  createWorkExportOdtRouteFor,
  createWorkExportRouteFor,
  startServer,
} from "../index.ts";

import { createWorkPdfRoute } from "./index.ts";
import { readPdfSource } from "./read-source.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const ASSIGNMENT = "00000000-0000-4000-8000-0000000000a1";
const DOC = "doc-a";
const NODE = "00000000-0000-4000-8000-000000000001";
const SOURCE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const KEY = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const WORK_TEXT = "Izmisljeni tekst rada o gradskim vrtovima.";
const BODY = `{"nodes":[{"children":[{"marks":[],"text":"${WORK_TEXT}","type":"text"}],"id":"${NODE}","type":"paragraph"}],"schemaVersion":1}`;
/** One invented word in every note and every link, so one search finds them all. */
const MARK = "zvrkomir";
const note = (kind: string) => `${MARK} ${kind} https://${MARK}-${kind}.example.invalid/put`;

/** Every file of the output, unpacked: what a reader of the file could find in it. */
function filesOf(bytes: Uint8Array): string {
  return [...unzipStored(bytes)]
    .map(([name, content]) => `${name}\n${Buffer.from(content).toString("utf8")}`)
    .join("\n");
}

async function setup(db: TestDatabase): Promise<WithActor> {
  await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
  await db.exec(
    readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
      /^\\ir institution\.inc\r?\n/mu,
      "",
    ),
  );
  return async (token, run) => {
    await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
    await db.exec("SET LOCAL ROLE ductus_app");
    try {
      return await run({
        async query<Row>(sql: string, args?: readonly unknown[]) {
          const { rows } = await db.query<Row>(sql, [...(args ?? [])]);
          return { rows, rowCount: rows.length };
        },
      });
    } finally {
      await db.exec("RESET ROLE");
    }
  };
}

/** The database with the receipt and its key of an invented submission; the text is the real read. */
async function withReceipt(withActor: WithActor): Promise<WithActor> {
  const source = await sourceOf(
    {
      ...PAYLOAD,
      documentId: DOC,
      revision: 1,
      artifactSha256: createHash("sha256").update(BODY).digest("hex"),
    },
    BODY,
  );
  const key = source.key as Record<string, unknown>;
  const answers: [string, object][] = [
    [
      "app.read_submission_receipt(",
      {
        outcome: "found",
        payload: source.receiptPayload,
        digest: source.payloadDigestSha256,
        signature: source.signature,
      },
    ],
    [
      "app.public_receipt_verification(",
      { ...key, outcome: "match", domain: key.evidenceDomainId },
    ],
  ];
  return (token, run) =>
    withActor(token, (tx) =>
      run({
        async query<Row>(sql: string, args?: readonly unknown[]) {
          const row = answers.find(([name]) => sql.includes(name))?.[1];
          if (row !== undefined) return { rows: [row as Row], rowCount: 1 };
          return tx.query(sql, args) as Promise<{ rows: Row[]; rowCount: number }>;
        },
      }),
    );
}

it("exports and submits the work without the student's notes and their links", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    const withActor = await setup(db);
    const tokenOf = async (name: string) =>
      (await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [name])).rows[0]!
        .token;
    const owner = await tokenOf("ana");
    const teacher = await tokenOf("vesna");
    const call = async (token: string, sql: string, args: readonly unknown[] = []) =>
      JSON.stringify((await withActor(token, (tx) => tx.query(sql, args))).rows);

    expect(await createLiveStates(withActor).publish(owner, DOC, null, BODY, 1)).toMatchObject({
      status: "accepted",
    });
    const reserved = await db.query<{ outcome: string }>(
      `SELECT pg_temp.call('ana', 'pkg-a', 'demo-biljeske', pg_temp.descriptor(),
                           0, repeat('a', 64), $1, repeat('b', 64)) AS outcome`,
      [BODY],
    );
    expect(reserved.rows[0]?.outcome).toBe("reserved");

    // The notes, each through the RPC of its own surface.
    // The note to herself is sealed in the browser; the server keeps its bytes as they come,
    // so the invented bytes here hold the word the search looks for.
    await call(
      owner,
      `SELECT * FROM collaboration.put_self_note_key($1, NULL, 600000, $2, $3, $4, $5, $6, $7)`,
      [KEY, ...[16, 12, 48, 16, 12, 48].map((size, i) => Buffer.alloc(size, i + 1))],
    );
    await call(owner, "SELECT * FROM collaboration.set_work_sealed_self_note($1, $2, $3, $4)", [
      DOC,
      KEY,
      Buffer.alloc(12, 4),
      Buffer.alloc(1296, `${note("sebi")} `),
    ]);
    expect(await createRevisionPoint(withActor)(owner, DOC, "Prva cjelina")).toMatchObject({
      revision: 1,
    });
    const versionNotes = createVersionNotes(withActor);
    expect(await versionNotes.set(owner, DOC, 1, note("verzija"))).toEqual({ status: "ok" });
    await call(owner, "SELECT * FROM institution.save_work_source($1, $2::jsonb)", [
      ASSIGNMENT,
      JSON.stringify({
        id: SOURCE,
        type: "book",
        year: 2026,
        title: "Izmišljeni priručnik o kišnim vrtovima",
        place: "Zagreb",
        publisher: "Naklada Zeleni oblak",
        authors: [{ kind: "organization", name: "Izmišljeno društvo za kišne vrtove" }],
      }),
    ]);
    const sourceNotes = "SELECT institution.source_notes($1, $2, $3, NULL, $4::jsonb) AS notes";
    await call(owner, sourceNotes, [
      DOC,
      SOURCE,
      "POST",
      JSON.stringify({ quote: note("navod"), page: "12", note: note("izvor") }),
    ]);
    await call(teacher, "SELECT institution.add_work_interview_question($1, NULL, $2)", [
      DOC,
      "Kako je nastao uvod?",
    ]);
    await call(teacher, "SELECT institution.invite_work_interview($1)", [DOC]);
    await call(
      owner,
      "SELECT institution.add_work_interview_note($1, $2, 'text/plain', convert_to($3, 'UTF8'))",
      [DOC, `${MARK}.txt`, note("razgovor")],
    );

    // They are kept and the student reads them, so their absence below is a finding.
    expect(
      await call(
        owner,
        "SELECT convert_from(note_ct, 'UTF8') AS note FROM collaboration.get_work_self_note($1)",
        [DOC],
      ),
    ).toContain(note("sebi"));
    expect(JSON.stringify(await versionNotes.list(owner, DOC, null))).toContain(note("verzija"));
    const kept = await call(owner, sourceNotes, [DOC, SOURCE, "GET", null]);
    expect(kept).toContain(note("navod"));
    expect(kept).toContain(note("izvor"));
    const interview = await db.query<{ found: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM institution.work_interview_note n
                       WHERE strpos(n::text, encode(convert_to($1, 'UTF8'), 'hex')) > 0) AS found`,
      [note("razgovor")],
    );
    expect(interview.rows[0]?.found).toBe(true);

    const converted: Buffer[] = [];
    const uploaded: Uint8Array[] = [];
    const running = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: [
        createWorkExportRouteFor({ withActor }),
        createWorkExportOdtRouteFor({ withActor }),
        createWorkPdfRoute(readPdfSource(withActor), async (docx) => {
          converted.push(docx);
          return Buffer.from("%PDF-1.7\n%%EOF");
        }),
        ...createGdocsRoutes({
          enabled: true,
          actors: {
            currentActorWithInstitution: async () => ({
              userId: "izmisljena-studentica",
              institutionId: "izmisljena-ustanova",
              institutionSlug: "izmisljena-ustanova",
            }),
          } as never,
          sources: institutionImportSourcesOf(
            new Map([["izmisljena-ustanova", { google: true, microsoft: false }]]),
          ),
          drive: createCloudDrive(
            cloudDriveConfigOf({
              ["CLOUD_IMPORT_GOOGLE_CLIENT_ID"]: "izmisljeni-google-klijent",
              ["CLOUD_IMPORT_GOOGLE_CLIENT_SECRET"]: "izmisljena-tajna",
            }),
            async () => {
              throw new Error("no call to the provider");
            },
          ),
          // The session is connected already; the consent has its own test.
          store: { ...createCloudSessionStore(), token: () => "izmisljeni-pristup" },
          read: createWorkExportReader(withActor),
          format: createWorkExportFormatReader(withActor),
          upload: async (_token, _name, docx) => {
            uploaded.push(docx);
            return { ok: true, fileId: "izmisljeni", documentUrl: "https://docs.example.invalid/" };
          },
          appOrigin: ORIGIN,
        }),
      ],
    });
    /** Every export of the student, unpacked, by its name. */
    const exported = async (): Promise<Record<string, string>> => {
      const at = `http://127.0.0.1:${running.port}/api/v1`;
      const cookie = `__Host-ductus_session=${owner}`;
      const get = async (path: string) => {
        const response = await fetch(at + path, { headers: { cookie } });
        expect([path, response.status]).toEqual([path, 200]);
        return new Uint8Array(await response.arrayBuffer());
      };
      const word = await get(`/works/${DOC}/export?format=docx`);
      const odt = await get(`/works/${DOC}/export/odt`);
      const pdf = await get(`/assignments/${ASSIGNMENT}/works/${DOC}/export/pdf`);
      const google = await fetch(`${at}/works/${DOC}/gdocs-export`, {
        method: "POST",
        headers: {
          cookie,
          origin: ORIGIN,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: "{}",
      });
      expect(google.status).toBe(200);
      return {
        word: filesOf(word),
        odt: filesOf(odt),
        pdf: filesOf(converted.at(-1)!),
        pdfAnswer: Buffer.from(
          (JSON.parse(Buffer.from(pdf).toString("utf8")) as { docxBase64: string }).docxBase64,
          "base64",
        ).toString("utf8"),
        google: filesOf(uploaded.at(-1)!),
      };
    };
    const withoutNotes = (outputs: Record<string, string>) => {
      for (const [name, text] of Object.entries(outputs)) {
        expect([name, text.includes(WORK_TEXT)]).toEqual([name, true]);
        expect([name, text.toLowerCase().includes(MARK)]).toEqual([name, false]);
      }
    };
    try {
      withoutNotes(await exported());

      // Submitted: the exports follow the submission, the teacher reads it, and the
      // package holds its text.
      const recorded = await db.query<{ outcome: string }>(
        `SELECT pg_temp.ask_as('ductus_worker', 'anon', format(
           'SELECT app.worker_record_reconstruction_checkpoint(%L::uuid, %L, 1, %L, %L)',
           '00000000-0000-4000-8000-0000000000d1', 'pkg-a', repeat('b', 64), $1::text)) AS outcome`,
        [BODY],
      );
      expect(recorded.rows[0]?.outcome).toBe("recorded");
      expect(
        await call(owner, "SELECT outcome FROM app.request_submission($1, 1)", [DOC]),
      ).toContain("requested");
      const submitted = await db.query<{ outcome: string }>(
        `SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
           (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a'), pg_temp.sha($1))) AS outcome`,
        [BODY],
      );
      expect(submitted.rows[0]?.outcome).toBe("recorded");

      const record = await createPortableRecordReader(await withReceipt(withActor))(
        owner,
        SUBMISSION_ID,
      );
      if (record.status !== "found") throw new Error(`record ${record.status}`);
      const built = await buildSubmissionPackage("package", {
        submissionId: SUBMISSION_ID,
        source: record.rows,
        dailyRoot: async () => ({ status: "pending" }),
        origin: ORIGIN,
        labels: receiptPdfHr,
        confirmationCode: null,
        elements: null,
        titles: null,
      });
      if (built.status !== "built") throw new Error(`package ${built.reason}`);
      const read = await createTeacherSubmittedVersion(withActor).get(teacher, DOC, 1);
      expect(read).toMatchObject({ status: "ok", body: BODY });
      withoutNotes({
        ...(await exported()),
        package: filesOf(built.bytes),
        submitted: JSON.stringify(read),
      });
    } finally {
      await running.close();
    }
  } finally {
    await db.close();
  }
});
