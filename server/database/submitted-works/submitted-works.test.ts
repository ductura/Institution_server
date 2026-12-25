// SRV-1109: the rows of app.fast_path_works as the sources of the Merlin
// package. All names, texts and ids are invented.
import { describe, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

import { createSubmittedWorksReader, sourceOf } from "./index.ts";

const S = "00000000-0000-4000-8000-0000000000e1";

describe("sourceOf", () => {
  const row = {
    student_id: S,
    given_name: "Demo",
    family_name: "Anić",
    document_id: "rad-izmisljeni-1",
    submitted: true,
    revision: "7",
    body: "{}",
  };

  it("reads a work row and a row without a work", () => {
    expect(sourceOf(row)).toEqual({
      studentId: S,
      givenName: "Demo",
      familyName: "Anić",
      work: {
        documentId: "rad-izmisljeni-1",
        submitted: true,
        revision: 7,
        body: "{}",
        submission: null,
      },
    });
    expect(
      sourceOf({ ...row, document_id: null, submitted: null, revision: null, body: null }),
    ).toEqual({ studentId: S, givenName: "Demo", familyName: "Anić", work: null });
  });

  it.each([
    ["an upper-case id", { student_id: S.toUpperCase() }],
    ["half a name pair", { given_name: null }],
    ["a revision that is not a number", { revision: "x" }],
    ["a missing text", { body: null }],
    ["a submission flag that is not a boolean", { submitted: "true" }],
    ["fields without a work", { document_id: null }],
  ])("throws on %s", (_, change) => {
    expect(() => sourceOf({ ...row, ...change })).toThrow();
  });
});

describe("createSubmittedWorksReader", () => {
  const A = "11111111-0000-4000-8000-000000000001";
  const LABEL = "f1000000-0000-4000-8000-000000000000";
  const rows = [
    {
      student_id: S,
      given_name: "Demo",
      family_name: "Anić",
      document_id: "rad-izmisljeni-1",
      submitted: true,
      revision: "7",
      body: "{}",
    },
  ];
  const style = {
    studentId: S,
    requestedMinute: new Date("2026-12-20T21:14:00.000Z"),
    submissionId: "00000000-0000-4000-8000-0000000000d1",
    style: "apa",
    printVersion: 1,
    profileId: "ffst-zavrsni",
  };
  const actorWith =
    (styles: object[]): WithActor =>
    (_token, run) =>
      run({
        query: (async (sql: string) => ({
          rows: sql.includes("app.fast_path_works") ? rows : styles,
        })) as unknown as ActorTransaction["query"],
      });
  const actor = actorWith([style]);

  it("hands over the names and the ids of an assignment that hides nobody", async () => {
    const read = await createSubmittedWorksReader(withRefs(actor))("izmisljeni-token", A);
    expect(read).toMatchObject({
      status: "read",
      withheld: false,
      students: [{ studentId: S, shownId: S, givenName: "Demo", familyName: "Anić" }],
    });
  });

  it("hands over a label and no name while the names are withheld", async () => {
    const hiding = withRefs(actor, { [LABEL]: S }, true);
    const read = await createSubmittedWorksReader(hiding)("izmisljeni-token", A);
    expect(read).toMatchObject({
      status: "read",
      withheld: true,
      students: [{ studentId: S, shownId: LABEL, givenName: null, familyName: null }],
    });
  });

  it("fails when the names are withheld and a student has no label", async () => {
    const read = createSubmittedWorksReader(withRefs(actor, {}, true));
    await expect(read("izmisljeni-token", A)).rejects.toThrow("without a shown id");
  });

  const submissionFor = async (styles: object[]) => {
    const read = await createSubmittedWorksReader(withRefs(actorWith(styles)))(
      "izmisljeni-token",
      A,
    );
    return read.status === "read" ? read.students[0]!.work!.submission : read;
  };

  it("hands over the minute and the citation style of the submission of the text (DAN-1678)", async () => {
    const requestedMinute = "2026-12-20T21:14:00.000Z";
    expect(await submissionFor([style])).toEqual({
      requestedMinute,
      citationStyle: "apa",
      printVersion: 1,
      tableLines: "three",
    });
    // A style this code cannot print is FPZG, as in the other exports.
    expect(await submissionFor([{ ...style, style: "buduci-stil" }])).toEqual({
      requestedMinute,
      citationStyle: "fpzg",
      printVersion: 1,
      tableLines: "three",
    });
    // 0: no version was recorded. The style of the others is not lost with it (DAN-1684).
    expect(await submissionFor([{ ...style, printVersion: 0 }])).toMatchObject({
      printVersion: null,
    });
  });

  it("hands over the lines of the tables by the profile of the submission", async () => {
    for (const profileId of [null, "fpzg-politologija-diplomski"])
      expect(await submissionFor([{ ...style, profileId }])).toMatchObject({ tableLines: "grid" });
    // With the names withheld nothing may tell the programme of a student.
    const hiding = withRefs(actor, { [LABEL]: S }, true);
    expect(await createSubmittedWorksReader(hiding)("izmisljeni-token", A)).toMatchObject({
      students: [{ work: { submission: { citationStyle: "apa", tableLines: "grid" } } }],
    });
  });

  it("hands over no submission once another revision is the submitted one", async () => {
    expect(await submissionFor([])).toBeNull();
  });

  it.each([
    ["a submission without a style", [{ ...style, style: null }]],
    ["no submission named", [{ ...style, submissionId: null }]],
    ["no print version read", [{ ...style, printVersion: null }]],
    ["no minute", [{ ...style, requestedMinute: null }]],
    ["no profile read", [{ ...style, profileId: undefined }]],
    ["two styles for one student", [style, style]],
  ])("throws on %s", async (_, styles) => {
    await expect(submissionFor(styles)).rejects.toThrow();
  });
});
