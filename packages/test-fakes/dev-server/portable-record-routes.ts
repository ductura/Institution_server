// The portable record of a submission on the dev fake server
// (student.portable-record.get, SRV-1312): only the student whose work holds
// the receipt with that submission id gets 200; anyone else, an unknown and a
// malformed id the same 404. The fake's submission receipt is not signed
// (UNSIGNED_SUBMISSION), so it answers the headers of the ZIP without its
// bytes, as the fake Merlin download does; the real ZIP is built and checked
// by server/downloads/portable-record.
import { createHash } from "node:crypto";

import type { Context, Handlers } from "./server.ts";
import { publishedGradesOf } from "./work-rubric-routes.ts";

const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

function record(
  { state, account }: Pick<Context<"student.portable-record.get">, "state" | "account">,
  asked: string,
) {
  if (account === null) return { error: "unauthorized" } as const;
  const submissionId = asked.toLowerCase();
  const work = LOWER_UUID.test(submissionId)
    ? state.works.find(
        (item) =>
          item.studentId === account.id &&
          item.submissionReceipt?.payload.submissionId === submissionId,
      )
    : undefined;
  if (work === undefined) return { error: "not_found" } as const;
  return {
    status: 200 as const,
    headers: {
      "content-type": "application/zip",
      "content-disposition": 'attachment; filename="prenosivi-zapis.zip"',
      "cache-control": "private, no-store",
      "x-content-sha256": createHash("sha256")
        .update(`prenosivi-zapis-${submissionId}`)
        .digest("hex"),
    },
  };
}

export const PORTABLE_RECORD_HANDLERS: Handlers = {
  "student.portable-record.get": (ctx) => record(ctx, ctx.params.submissionId),
  // R-25: the same answer; the fake signs nothing and sends no bytes.
  "student.portable-record-second.get": (ctx) => record(ctx, ctx.params.submissionId),
  // NF-S-EVID-IZVOZ-SRV: the evidence export of a work, only for the student
  // who owns it; anyone else (a teacher of the work too) and an unknown work
  // the same 404. The fake keeps no segments, so it answers the headers of the
  // ZIP without its bytes; the real ZIP is built and checked by
  // server/evidence/evidence-export.
  "student.evidence-export.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find(
      (item) => item.documentId === params.documentId && item.studentId === account.id,
    );
    if (work === undefined) return { error: "not_found" };
    return {
      status: 200,
      headers: {
        "content-type": "application/zip",
        "content-disposition": 'attachment; filename="evidencija-rada.zip"',
        "cache-control": "private, no-store",
        "x-content-sha256": createHash("sha256")
          .update(`evidencija-rada-${work.documentId}`)
          .digest("hex"),
      },
    };
  },
  // OC-83: the record of a published grade, only for the student who owns the
  // work; anyone else and a work without a published grade the same 404. The
  // fake answers the headers of the ZIP without its bytes; the real ZIP is
  // built by server/http/portable-record/grade-record.ts.
  "student.grade-record.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find(
      (item) => item.documentId === params.documentId && item.studentId === account.id,
    );
    if (work === undefined) return { error: "not_found" };
    const grade = publishedGradesOf(state, work.documentId).at(-1);
    if (grade === undefined) return { error: "not_found" };
    return {
      status: 200,
      headers: {
        "content-type": "application/zip",
        "content-disposition": 'attachment; filename="zapis-ocjene.zip"',
        "cache-control": "private, no-store",
        "x-content-sha256": createHash("sha256")
          .update(`zapis-ocjene-${work.documentId}-${grade.id}`)
          .digest("hex"),
      },
    };
  },
  // NF-PORTFELJ: the process portfolio of the named works, only when every one
  // is the caller's own and holds a receipt; any other (another's, unknown,
  // never submitted) makes the whole answer 404, a repeated id 422. The fake
  // answers the headers of the ZIP without its bytes; the real ZIP is built by
  // server/http/portable-record/process-portfolio.ts.
  "student.process-portfolio.post": ({ state, account, body }) => {
    if (account === null) return { error: "unauthorized" };
    const ids = body.assignmentIds;
    if (new Set(ids).size !== ids.length) return { error: "invalid_input" };
    const works = ids.map((id) =>
      state.works.find(
        (item) =>
          item.studentId === account.id &&
          item.assignmentId === id &&
          item.submissionReceipt !== null,
      ),
    );
    if (works.some((work) => work === undefined)) return { error: "not_found" };
    return {
      status: 200,
      headers: {
        "content-type": "application/zip",
        "content-disposition": 'attachment; filename="portfelj-procesa.zip"',
        "cache-control": "private, no-store",
        "x-content-sha256": createHash("sha256")
          .update(`portfelj-procesa-${[...ids].sort().join(",")}`)
          .digest("hex"),
      },
    };
  },
};
