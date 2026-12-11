// SRV-PRILOZI-ISTR on the dev fake server: a source file such as analysis.py is
// accepted as text like on the real server, and the package digest is the
// manifest of the contract (format, submission time, files), not a hash of the
// file hashes. Every account, file and title is invented.
import { describe, expect, it } from "vitest";

import { researchAttachmentManifestSha256 } from "../../../server/domain/index.ts";

import { createState } from "./index.ts";
import { RESEARCH_ATTACHMENT_HANDLERS } from "./research-attachment-routes.ts";
import type { State } from "./state.ts";

type Answer = { status?: number; error?: string; body?: Record<string, unknown> };
const call = (
  state: State,
  id: keyof typeof RESEARCH_ATTACHMENT_HANDLERS,
  studentId: string,
  params: object,
  body?: object,
) =>
  (RESEARCH_ATTACHMENT_HANDLERS[id] as (ctx: unknown) => Answer)({
    state,
    account: { id: studentId, roles: ["student"] },
    header: () => undefined,
    params,
    query: {},
    body,
    now: new Date("2026-12-01T10:00:00.000Z"),
  });

const DESCRIPTION = {
  title: "Izmišljena analiza",
  authors: ["Horvat, A."],
  year: 2026,
  versionLabel: null,
  description: null,
  license: null,
  includeInSubmission: true,
};

describe("research attachments on the dev fake server", () => {
  it("accepts source code by its extension and digests the manifest of the contract", () => {
    const state = createState();
    const work = state.works[0]!;
    const params = { assignmentId: work.assignmentId };
    const upload = call(state, "student.research-attachments.post", work.studentId, params, {
      kind: "code",
      fileName: "analysis.py",
      contentBase64: Buffer.from("print('izmisljeno')\n").toString("base64"),
      ...DESCRIPTION,
    });
    expect(upload.status).toBe(200);
    const attachment = (upload.body as { attachment: Record<string, unknown> }).attachment;
    expect(attachment).toMatchObject({ mediaType: "text/plain", kind: "code" });
    expect(attachment.citation).toEqual({
      reference: "Horvat, A. (2026). Izmišljena analiza [Softver].",
      inText: "(Horvat, 2026)",
    });

    Object.assign(work, { state: "submitted", submittedAt: "2026-12-01T11:00:00.000Z" });
    const list = call(state, "student.research-attachments.get", work.studentId, params);
    const submission = (list.body as { submission: { manifestSha256: string } }).submission;
    expect(submission.manifestSha256).toBe(
      researchAttachmentManifestSha256("2026-12-01T11:00:00.000Z", [
        {
          attachmentId: attachment.attachmentId as string,
          kind: "code",
          fileName: "analysis.py",
          mediaType: "text/plain",
          byteSize: attachment.byteSize as number,
          sha256: attachment.sha256 as string,
          version: 1,
          title: "Izmišljena analiza",
          authors: ["Horvat, A."],
          year: 2026,
          versionLabel: null,
          license: null,
        },
      ]),
    );
  });
});
