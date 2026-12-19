// PRILOG-CRTEZ-VERZIJE-SRV on the dev fake server: a DWG needs its image, a PDF is
// its own image, a new version names the newest one. Every file is invented.
import { describe, expect, it } from "vitest";

import { createState } from "./index.ts";
import type { State } from "./state.ts";
import { WORK_DRAWING_HANDLERS } from "./work-drawing-routes.ts";

type Answer = { status?: number; error?: string; body?: Record<string, unknown> };
const call = (
  state: State,
  id: keyof typeof WORK_DRAWING_HANDLERS,
  studentId: string,
  params: object,
  body?: object,
) =>
  (WORK_DRAWING_HANDLERS[id] as (ctx: unknown) => Answer)({
    state,
    account: { id: studentId, roles: ["student"] },
    header: () => undefined,
    params,
    query: {},
    body,
    now: new Date("2026-12-01T10:00:00.000Z"),
  });

const b64 = (text: string): string => Buffer.from(text).toString("base64");
const PDF = b64("%PDF-1.7\nizmisljeni crtez\n");

describe("work drawings on the dev fake server", () => {
  it("takes a DWG only with its image and keeps the versions newest first", () => {
    const state = createState();
    const work = state.works[0]!;
    const params = { assignmentId: work.assignmentId };
    const dwg = { fileName: "tlocrt.dwg", contentBase64: b64("AC1032 izmisljeno") };

    expect(
      call(state, "student.work-drawings.post", work.studentId, params, {
        title: "Tlocrt",
        summary: null,
        previewBase64: null,
        ...dwg,
      }).error,
    ).toBe("invalid_input");

    const first = call(state, "student.work-drawings.post", work.studentId, params, {
      title: "Tlocrt",
      summary: null,
      previewBase64: PDF,
      ...dwg,
    });
    expect(first.status).toBe(200);
    const drawing = (first.body as { drawing: { drawingId: string } }).drawing;
    expect(first.body).toMatchObject({ created: true });

    const second = call(
      state,
      "student.work-drawing-versions.post",
      work.studentId,
      { drawingId: drawing.drawingId },
      {
        expectedVersion: 1,
        summary: "Izmjena.",
        fileName: "tlocrt.pdf",
        contentBase64: PDF,
        previewBase64: null,
      },
    );
    const versions = (
      second.body as {
        drawing: { versions: { version: number; preview: { sameAsFile: boolean } }[] };
      }
    ).drawing.versions;
    expect(versions.map((v) => v.version)).toEqual([2, 1]);
    expect(versions[0]!.preview.sameAsFile).toBe(true);
    expect(versions[1]!.preview.sameAsFile).toBe(false);
  });
});
