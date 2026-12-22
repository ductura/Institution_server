import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import {
  digestSubmissionReceiptPayloadV2,
  isEvidenceSegmentV2,
  isSignedSubmissionReceiptV2,
  REVISION_ZERO_JCS,
  REVISION_ZERO_SHA256,
  REVISION_ZERO_V4_JCS,
  REVISION_ZERO_V4_SHA256,
} from "../../server/domain/index.ts";
import { ROUTES } from "../../server/contracts/index.ts";
import {
  incompleteFields,
  parseDeclarationPutBody,
} from "../../server/domain/declaration/index.ts";
import { noticeFingerprint } from "../../server/domain/notice/index.ts";
import { assertVisibleToTeacher, initialCommit, seedSubmission } from "./seed-predaja.ts";

it("sends a valid first segment whose final hash matches the edited snapshot", () => {
  const work = {
    status: "opened" as const,
    documentId: "izmisljeni-rad",
    document: Buffer.from(REVISION_ZERO_JCS).toString("base64"),
    documentHash: REVISION_ZERO_SHA256,
    evidenceProfileId: "standard-v1",
    currentRevision: 0,
  };
  const instant = "2026-11-20T08:00:00.000Z";
  const text = "Izmišljeni tekst o gradskim vrtovima.";
  const body = initialCommit(work, text, instant);
  const segment: unknown = JSON.parse(
    Buffer.from(body.segments[0] ?? "", "base64").toString("utf8"),
  );
  const snapshot = Buffer.from(body.document, "base64").toString("utf8");
  expect(isEvidenceSegmentV2(segment)).toBe(true);
  expect(segment).toMatchObject({
    predecessorSegmentHash: null,
    initialDocumentHash: REVISION_ZERO_SHA256,
    finalDocumentHash: createHash("sha256").update(snapshot).digest("hex"),
  });
  expect(snapshot).toContain(text);
  expect(initialCommit(work, text, instant)).toEqual(body);
  expect(() => initialCommit({ ...work, documentHash: "0".repeat(64) }, text, instant)).toThrow();
});

it("KR-V4-SRV: the first segment of a new v4 work keeps the work's version and format", () => {
  const work = {
    status: "opened" as const,
    documentId: "izmisljeni-rad-v4",
    document: Buffer.from(REVISION_ZERO_V4_JCS).toString("base64"),
    documentHash: REVISION_ZERO_V4_SHA256,
    evidenceProfileId: "standard-v1",
    currentRevision: 0,
  };
  const body = initialCommit(work, "Izmišljeni tekst.", "2026-11-20T08:00:00.000Z");
  const snapshot = Buffer.from(body.document, "base64").toString("utf8");
  expect(JSON.parse(snapshot)).toMatchObject({ schemaVersion: 4, sources: [] });
  const segment: unknown = JSON.parse(
    Buffer.from(body.segments[0] ?? "", "base64").toString("utf8"),
  );
  expect(isEvidenceSegmentV2(segment)).toBe(true);
  expect(segment).toMatchObject({
    initialDocumentHash: REVISION_ZERO_V4_SHA256,
    finalDocumentHash: createHash("sha256").update(snapshot).digest("hex"),
    captureContext: { transactionFormat: "ductus-edit-steps-v4" },
  });
});

/** The student routes the seed calls, as plain responses; `extra` answers the rest. */
async function fakeStudentApi(
  extra: (path: string, body: object | undefined, calls: string[]) => Response | undefined,
) {
  const vector = new URL(
    "../../server/contracts/vectors/submission.submit-third.post.json",
    import.meta.url,
  );
  const data = JSON.parse(readFileSync(vector, "utf8")) as {
    vectors: { name: string; response: { body: { receipt: unknown } } }[];
  };
  const receipt = data.vectors.find(({ name }) => name === "submitted")?.response.body.receipt;
  if (!isSignedSubmissionReceiptV2(receipt)) throw new Error("Missing submission vector");
  const { assignmentId, documentId } = receipt.payload;
  receipt.payload.revision = 1;
  receipt.payloadDigestSha256 = (await digestSubmissionReceiptPayloadV2(receipt.payload)).sha256;
  const scenario = {
    code: "IZMISLJENI1",
    course: "Izmišljeni kolegij",
    title: "Izmišljeni zadatak",
    text: "Izmišljeni tekst.",
    afterDeadline: false,
  };
  const calls: string[] = [];
  const writes: string[] = [];
  let acknowledged: object | undefined;
  let declared = false;
  let submitted = false;
  const form = { formId: "test-izjava", formVersion: 1, formSha256: "a".repeat(64) };
  const api = async (path: string, body?: object, method = "POST") => {
    calls.push(path);
    if (body !== undefined) writes.push(`${method} /api/v1/${path}`);
    const called = (suffix: string) => calls.some((call) => call.endsWith(suffix));
    switch (path) {
      case "student/assignments":
        return Response.json({
          courses: called("/enrollments")
            ? [
                {
                  name: scenario.course,
                  assignments: [{ id: assignmentId, title: scenario.title }],
                },
              ]
            : [],
        });
      case `student/assignments/${assignmentId}/notice`:
        return Response.json({
          assignmentId,
          versionNo: 1,
          readAt: null,
          acknowledgedAt: called("/acknowledgment") ? "acked" : null,
          templateVersion: 1,
          title: scenario.title,
          instructions: "Izmišljene upute.",
          workType: "short_paper",
          opensAt: "2026-11-01T07:00:00.000Z",
          dueAt: "2027-01-31T22:59:00.000Z",
          aiPolicy: "prohibited",
          aiPurposes: [],
          evidenceProfile: "basic",
          wordMin: null,
          wordMax: null,
          // Sent by the notice route, but not a member of the fingerprint.
          purposeCatalogVersion: 1,
        });
      case `institution/assignments/${assignmentId}/acknowledgment`:
        acknowledged = body;
        return Response.json({});
      case "evidence/open":
        return Response.json({
          status: "opened",
          documentId,
          document: Buffer.from(REVISION_ZERO_JCS).toString("base64"),
          documentHash: REVISION_ZERO_SHA256,
          evidenceProfileId: "standard-v1",
          currentRevision: called("/commit") ? 1 : 0,
        });
      case "evidence/commit":
        expect(body).toMatchObject({ documentId, baseRevision: 0 });
        return Response.json({ revision: 1 });
      case `student/assignments/${assignmentId}/declaration-v2`:
        if (body !== undefined) {
          // The server's own parse and completeness check of the confirming body.
          const parsed = parseDeclarationPutBody(body);
          if (!parsed.ok) return Response.json({}, { status: 422 });
          expect(parsed.body).toMatchObject({ baseVersion: 0, revision: 1, form });
          if (incompleteFields(parsed.body).length > 0) return Response.json({}, { status: 409 });
          declared = parsed.body.confirm;
        }
        return Response.json({
          state: submitted ? "bound" : declared ? "confirmed" : "none",
          submitted,
          version: declared ? 1 : 0,
          currentForm: { ...form, text: "Izmišljeni obrazac." },
        });
      case "submission/v3":
        // The gate of the server: no submission without a confirmed declaration.
        if (!declared) return Response.json({ status: "declaration_required" }, { status: 409 });
        expect(body).toEqual({ documentId, revision: 1 });
        submitted = true;
        return Response.json({ status: "submitted", receipt });
      case "student/assignment-work":
        return Response.json({ assignments: [{ assignmentId, workState: "submitted" }] });
      default:
        return extra(path, body, calls) ?? Response.json({});
    }
  };
  return {
    api,
    calls,
    writes,
    scenario,
    assignmentId,
    documentId,
    acknowledged: () => acknowledged,
  };
}

it("reuses enrollment, acknowledgment and revision across two seed runs", async () => {
  const { api, calls, scenario, assignmentId, acknowledged } = await fakeStudentApi(
    () => undefined,
  );
  await seedSubmission(api, scenario);
  const secondRun = calls.length;
  await seedSubmission(api, scenario);
  expect(calls.slice(secondRun).filter((path) => path !== "student/assignments")).toEqual([
    `student/assignments/${assignmentId}/notice`,
    "evidence/open",
    `student/assignments/${assignmentId}/declaration-v2`,
    "submission/v3",
    "submission/v3",
    "student/assignment-work",
  ]);
  expect(calls.filter((path) => path === "evidence/commit")).toHaveLength(1);
  expect(calls.filter((path) => path.endsWith("/acknowledgment"))).toHaveLength(1);
  expect(acknowledged()).toEqual({
    versionNo: 1,
    fingerprint: await noticeFingerprint({
      templateVersion: 1,
      title: scenario.title,
      instructions: "Izmišljene upute.",
      workType: "short_paper",
      opensAt: "2026-11-01T07:00:00.000Z",
      dueAt: "2027-01-31T22:59:00.000Z",
      aiPolicy: "prohibited",
      aiPurposes: [],
      evidenceProfile: "basic",
      wordMin: null,
      wordMax: null,
    }),
  });
});

// The seed submits as the web does: the confirmed declaration, then the web's
// major of the submission. The older majors are not in the seed's calls.
it("confirms the declaration before it submits with the web's major", async () => {
  const { api, writes, scenario, assignmentId } = await fakeStudentApi(() => undefined);
  await seedSubmission(api, scenario);
  const published = (id: string) => {
    const route = ROUTES.find((entry) => entry.id === id);
    return `${route?.method} ${route?.path.replace("{assignmentId}", assignmentId)}`;
  };
  const declaration = published("student.declaration-second.put");
  const submission = published("submission.submit-third.post");
  const sent = () => writes.filter((write) => /declaration|submission/u.test(write));
  expect(sent()).toEqual([declaration, submission, submission]);
  // A second run confirms nothing again.
  await seedSubmission(api, scenario);
  expect(sent()).toEqual([declaration, submission, submission, submission, submission]);
});

// SRV-SEED-DOCX-PREGLED: preview, prepare and confirmation before the one
// commit; after the submission, every run expects the refused preview.
it("imports the invented DOCX once and checks the refused preview on every run", async () => {
  const importId = "00000000-0000-4000-8000-0000000000c1";
  let refusal = 403;
  const { api, calls, scenario, documentId } = await fakeStudentApi((path, body, made) => {
    const imports = `works/${encodeURIComponent(documentId)}/imports`;
    if (path === `${imports}/preview`) {
      expect(body).toMatchObject({ fileName: "Esej-izmisljeni.docx" });
      if (made.includes("submission/v3"))
        return Response.json({ error: "import_not_allowed" }, { status: refusal });
      return Response.json({
        source: "import",
        content: { nodes: [{ text: "Izmišljeni tekst." }] },
      });
    }
    if (path === imports)
      return Response.json({ importId, manifestSha256: "1".repeat(64) }, { status: 201 });
    if (path === `${imports}/${importId}/confirm`) {
      expect(body).toEqual({ importId, manifestSha256: "1".repeat(64) });
      return Response.json({ importId, eventId: importId });
    }
    return undefined;
  });
  const docx = { ...scenario, importDocx: true };
  await seedSubmission(api, docx);
  const imports = `works/${encodeURIComponent(documentId)}/imports`;
  const first = calls.filter((path) => path.startsWith("works/") || path === "evidence/commit");
  expect(first).toEqual([
    `${imports}/preview`,
    imports,
    `${imports}/${importId}/confirm`,
    "evidence/commit",
    `${imports}/preview`,
  ]);
  const secondRun = calls.length;
  await seedSubmission(api, docx);
  expect(calls.slice(secondRun).filter((path) => path.startsWith("works/"))).toEqual([
    `${imports}/preview`,
  ]);
  // A preview the submitted work still accepts fails the seed.
  refusal = 200;
  await expect(seedSubmission(api, docx)).rejects.toThrow("Pregled uvoza na predanom radu");
});

it("SEED-PREDANI-RAD: the teacher's overview must list the work as submitted", async () => {
  const seeded = { assignmentId: "a-1", documentId: "d-1" };
  const overview = (submissions: object[]) => async (path: string) => {
    expect(path).toBe("teacher/assignments/a-1/submissions");
    return Response.json({ submissions });
  };
  await expect(
    assertVisibleToTeacher(overview([{ documentId: "d-1", submitted: true, revision: 1 }]), seeded),
  ).resolves.toBeUndefined();
  for (const entry of [
    { documentId: "d-1", submitted: false, revision: null },
    { documentId: "d-2", submitted: true, revision: 1 },
  ])
    await expect(assertVisibleToTeacher(overview([entry]), seeded)).rejects.toThrow(
      "Nastavnik ne vidi",
    );
});
