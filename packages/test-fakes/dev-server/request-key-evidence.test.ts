// ARH-S9b on the dev fake server: the evidence of the student's work and the milestones of a teacher.
// The same requestKey writes nothing again and answers with what was stored; with other content it is
// the route's own refusal (409 only where the contract declares it); without a key every request
// writes as before. All texts are invented.
import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { VECTORS } from "../../../server/contracts/generated/fake-server/index.ts";
import { plantAddinLink } from "./addin-link-routes.ts";
import { fakeCloudConnect } from "./cloud-import-routes.ts";
import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const WORK = `/api/v1/works/${IDS.document}`;

const WORK_SOURCE = {
  id: "00000000-0000-4000-8000-00000000c0a1",
  type: "book",
  authors: [{ kind: "person", family: "Matić", given: "Autor" }],
  year: 2019,
  title: "Knjiga o kućnom kompostiranju",
  place: "Lipovac",
  publisher: "Naklada Lipa",
};

const BOUNDARY = "izmisljena-granica";
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
const proofForm = (page: string, requestKey?: string): Buffer => {
  const field = (name: string, value: string) =>
    `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
  return Buffer.concat([
    Buffer.from(field("page", page)),
    Buffer.from(requestKey === undefined ? "" : field("requestKey", requestKey)),
    Buffer.from(
      `--${BOUNDARY}\r\nContent-Disposition: form-data; name="image"; filename="isjecak.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`,
    ),
    JPEG,
    Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
  ]);
};

// The invented DOCX of the contract; one byte of its end record (the comment) makes it another file.
const DOCX = (
  VECTORS.find((v) => v.route === "work.imports.post" && v.name === "preview")!.request.body as {
    fileBase64: string;
  }
).fileBase64;
const OTHER_DOCX = (() => {
  const bytes = Buffer.from(DOCX, "base64");
  const other = Buffer.concat([bytes, Buffer.from("x")]);
  other.writeUInt16LE(1, bytes.length - 2);
  return other.toString("base64");
})();
const CLOUD = `${WORK}/cloud-imports/google`;
const CLOUD_FILE = "1izmisljeniDatoteka-0001";

const CASES = [
  {
    id: "work.imports.post",
    as: "student",
    path: `${WORK}/imports`,
    body: { fileBase64: DOCX, fileName: "Seminar.docx" },
    other: { fileBase64: DOCX, fileName: "Drugi.docx" },
    refusal: 422,
  },
  {
    id: "work.milestone-versions.post",
    as: "student",
    path: `${WORK}/milestones/${IDS.milestone}/versions`,
    body: { fileBase64: DOCX },
    other: { fileBase64: OTHER_DOCX },
    refusal: 422,
  },
  {
    id: "work.cloud-imports.versions.post",
    as: "student",
    path: `${CLOUD}/versions`,
    body: { fileRef: CLOUD_FILE, versionId: "izmisljena-verzija-0002" },
    other: { fileRef: CLOUD_FILE, versionId: "izmisljena-verzija-0001" },
    refusal: 422,
  },
  {
    id: "work.cloud-imports.milestone-versions.post",
    as: "student",
    path: `${CLOUD}/milestones/${IDS.milestone}/versions`,
    body: {
      fileRef: CLOUD_FILE,
      versionIds: ["izmisljena-verzija-0002", "izmisljena-verzija-0001"],
    },
    other: { fileRef: CLOUD_FILE, versionIds: ["izmisljena-verzija-0002"] },
    refusal: 422,
  },
  {
    id: "student.submission-notes.post",
    as: "student",
    path: "/api/v1/student/submission-notes",
    body: { assignmentId: IDS.assignment, text: "Prva napomena." },
    other: { assignmentId: IDS.assignment, text: "Druga napomena." },
    refusal: 422,
  },
  {
    id: "work.origin-changes.post",
    as: "student",
    path: `${WORK}/origin-changes`,
    body: { kind: "unknown_input", characters: 30 },
    other: { kind: "unknown_input", characters: 31 },
    refusal: 422,
  },
  {
    id: "work.ai-transfer.post",
    as: "student",
    path: `${WORK}/ai-transfers`,
    body: { responseId: "000000a1-0000-4000-8000-000000000002", text: "tramvajskoj stanici" },
    other: { responseId: "000000a1-0000-4000-8000-000000000002", text: "tramvajskoj" },
    refusal: 422,
  },
  {
    id: "work.milestone-plan.add.post",
    as: "nastavnik",
    path: `${WORK}/milestone-plan/milestones`,
    body: { title: "Zaključak", dueAt: "2099-12-30T10:00:00Z", submits: "current_version" },
    other: { title: "Uvod", dueAt: "2099-12-30T10:00:00Z", submits: "current_version" },
    refusal: 409,
  },
] as const;

describe("the request key of the evidence of a work", () => {
  it.each(CASES)("$id", async ({ id, as, path, body, other, refusal }) => {
    const state = createState();
    const headers = { ...(await signIn(state, as)), ...ORIGIN };
    const post = (content: object) => {
      // One connection to the cloud storage serves one request, so every press has its own.
      if (path.startsWith(CLOUD)) fakeCloudConnect(state, "google");
      return send(state, path, { method: "POST", headers, body: content });
    };
    const requestKey = randomUUID();

    const first = await post({ ...body, requestKey });
    expect(contractProblems(id, first)).toEqual([]);
    expect([200, 201]).toContain(first.status);
    const again = await post({ ...body, requestKey: requestKey.toUpperCase() });
    expect(again.status).toBe(first.status);
    expect(again.json).toEqual(first.json);
    expect((await post({ ...other, requestKey })).status).toBe(refusal);
    const unkeyed = await post(body);
    expect(unkeyed.status).toBe(first.status);
    expect(unkeyed.json).not.toEqual(first.json);
  });

  it("work.input-rhythm.post keeps one burst for one key", async () => {
    const state = createState();
    const headers = { ...(await signIn(state, "student")), ...ORIGIN };
    const post = (content: object) =>
      send(state, `${WORK}/input-rhythm`, { method: "POST", headers, body: content });
    const bursts = async () => {
      const read = await send(state, `${WORK}/input-rhythm`, {
        headers: await signIn(state, "nastavnik"),
      });
      return (read.json as { bursts: unknown[] }).bursts.length;
    };
    const before = await bursts();
    const requestKey = randomUUID();

    for (const key of [requestKey, requestKey.toUpperCase()]) {
      const answer = await post({ gapsMs: [120, 80], requestKey: key });
      expect(answer.json).toEqual({ recorded: true });
    }
    expect(await bursts()).toBe(before + 1);
    expect((await post({ gapsMs: [120, 81], requestKey })).status).toBe(422);
    await post({ gapsMs: [120, 80] });
    expect(await bursts()).toBe(before + 2);
  });

  it("student.source-proofs.post keeps one proof for one key", async () => {
    const state = createState();
    const headers = { ...(await signIn(state, "student")), ...ORIGIN };
    const source = `/api/v1/student/assignments/${IDS.assignment}/sources/${WORK_SOURCE.id}`;
    const saved = await send(state, source, {
      method: "PUT",
      headers,
      body: { record: WORK_SOURCE },
    });
    expect(saved.status).toBe(200);
    const post = (page: string, requestKey?: string) =>
      send(state, `${source}/proofs`, {
        method: "POST",
        headers: { ...headers, "content-type": `multipart/form-data; boundary=${BOUNDARY}` },
        raw: proofForm(page, requestKey),
      });
    const requestKey = randomUUID();

    const first = await post("14", requestKey);
    expect(contractProblems("student.source-proofs.post", first)).toEqual([]);
    expect(first.status).toBe(201);
    const again = await post("14", requestKey.toUpperCase());
    expect([again.status, again.json]).toEqual([201, first.json]);
    expect((await post("15", requestKey)).status).toBe(422);
    const unkeyed = await post("14");
    expect(unkeyed.status).toBe(201);
    expect(unkeyed.json).not.toEqual(first.json);
  });

  it("addin.records.post repeats a snapshot inside the ten seconds, and only for its own link", async () => {
    const state = createState();
    const link = (token: string) => {
      plantAddinLink(state, {
        assignmentId: IDS.assignment,
        studentId: IDS.student,
        token,
      });
      return (content: object) =>
        send(state, "/api/v1/addin/records", {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
          body: { kind: "snapshot", trigger: "save", text: "Tekst.", ...content },
        });
    };
    const post = link("a".repeat(43));
    const elsewhere = link("b".repeat(43));
    const requestKey = randomUUID();

    const first = await post({ requestKey });
    expect(contractProblems("addin.records.post", first)).toEqual([]);
    expect(first.status).toBe(201);
    const again = await post({ requestKey: requestKey.toUpperCase() });
    expect([again.status, again.json]).toEqual([201, first.json]);
    expect((await post({ requestKey, text: "Drugi." })).status).toBe(422);
    expect((await post({})).status).toBe(429);
    const other = await elsewhere({ requestKey });
    expect(other.status).toBe(201);
    expect(other.json).not.toEqual(first.json);
  });
});
