// A cloud version previewed on the dev fake server keeps its importKind in the
// list of imports (work.imports.get), as the real data port keeps the stored
// cloud-version; a file upload stays file-upload. Every value is invented.
import { describe, expect, it } from "vitest";

import { CLOUD_IMPORT_HANDLERS, fakeCloudConnect } from "./cloud-import-routes.ts";
import { IMPORT_HANDLERS } from "./import-routes.ts";
import type { State } from "./state.ts";

const STUDENT = { id: "izmisljeni-student-1" };
const DOC = "izmisljeni-rad-0001";
const NOW = new Date("2026-11-20T11:00:00.000Z");

function state(): State {
  return {
    assignments: [{ id: "izmisljeni-zadatak", content: { importAllowed: true } }],
    courses: [],
    mentorships: [],
    revisionRequests: [],
    works: [
      {
        documentId: DOC,
        studentId: STUDENT.id,
        assignmentId: "izmisljeni-zadatak",
        revision: 3,
        state: "draft",
        submittedAt: null,
      },
    ],
  } as unknown as State;
}

type Answer = { status: number; body: Record<string, unknown> };
const call = (handler: unknown, input: Record<string, unknown>) =>
  (handler as (input: unknown) => Answer)({
    account: STUDENT,
    query: {},
    body: undefined,
    now: NOW,
    ...input,
  });

describe("the fake cloud import in the list of imports", () => {
  it("lists a previewed cloud version as cloud-version, not as a file upload", () => {
    const fake = state();
    fakeCloudConnect(fake, "google");
    const preview = call(CLOUD_IMPORT_HANDLERS["work.cloud-imports.versions.post"], {
      state: fake,
      params: { documentId: DOC, provider: "google" },
      body: { fileRef: "1izmisljeniDatoteka-0001", versionId: "izmisljena-verzija-0002" },
    });
    expect(preview.status).toBe(201);
    expect(preview.body.importKind).toBe("cloud-version");

    const listed = call(IMPORT_HANDLERS["work.imports.get"], {
      state: fake,
      params: { documentId: DOC },
    });
    expect(listed.status).toBe(200);
    const imports = listed.body.imports as Record<string, unknown>[];
    expect(imports).toHaveLength(1);
    expect(imports[0]).toMatchObject({
      importId: preview.body.importId,
      importKind: "cloud-version",
      fileName: null,
      state: "pending",
    });
  });
});
