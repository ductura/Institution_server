import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import {
  createConsultationMinutes,
  createConsultationRecords,
  type WithActor,
} from "../../database/index.ts";

// SRV-PREDANO-8 over a real database: the teacher confirms a record once, the copy
// kept then is what the file holds (an addition made later stays out), the student
// and strangers read a missing record, and the student's answer is read live.
const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const DOCUMENT = "doc-a";
const STUDENT = "D".repeat(43);
const TEACHER = "A".repeat(43);
const OTHER_STUDENT = "E".repeat(43);
const OTHER_TENANT = "I".repeat(43);

it("confirms a record once and gives the copy kept at the confirmation, to the teacher only", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    await db.exec(
      readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
        /^\\ir institution\.inc\r?\n/mu,
        "",
      ),
    );
    const withActor: WithActor = async (token, run) => {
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
    const records = createConsultationRecords(withActor);
    const port = createConsultationMinutes(withActor);
    await db.query(
      `INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
       SELECT document_id, institution_id, 1, 0, principal_id, content_hash
         FROM evidence.document_revision WHERE document_id = $1 AND revision = 0`,
      [DOCUMENT],
    );
    const created = await records.create(TEACHER, DOCUMENT, {
      heldOn: "2026-11-18",
      revision: 1,
      topic: "Izmišljena struktura rada",
      agreement: "Dodati zaključak do petka.",
    });
    if (created.status !== "ok") throw new Error("record not created");
    const id = created.record.id;
    expect((await records.addAddition(TEACHER, DOCUMENT, id, "Prva dopuna.")).status).toBe("ok");
    await withActor(TEACHER, (tx) =>
      tx.query("SELECT collaboration.add_consultation_task_v2($1, $2::uuid, $3, $4, $5::date)", [
        DOCUMENT,
        id,
        "Dopuniti uvod.",
        "student_task",
        "2026-12-20",
      ]),
    );

    // Nothing is confirmed yet: the list is empty and the file is a missing record.
    expect(await port.listConfirmations(TEACHER, DOCUMENT)).toEqual({
      status: "ok",
      confirmations: [],
    });
    expect(await port.minutes(TEACHER, DOCUMENT, id)).toEqual({ status: "not_found" });

    // The student, another student, another institution, an unknown work and a record
    // that is not there read a missing one; no session is unauthenticated.
    for (const token of [STUDENT, OTHER_STUDENT, OTHER_TENANT]) {
      expect(await port.confirm(token, DOCUMENT, id)).toEqual({ status: "not_found" });
      expect(await port.listConfirmations(token, DOCUMENT)).toEqual({ status: "not_found" });
    }
    expect(await port.confirm(TEACHER, "doc-nema", id)).toEqual({ status: "not_found" });
    expect(await port.confirm(TEACHER, DOCUMENT, "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c99")).toEqual({
      status: "not_found",
    });
    expect(await port.confirm("x".repeat(43), DOCUMENT, id)).toEqual({
      status: "unauthenticated",
    });

    const confirmed = await port.confirm(TEACHER, DOCUMENT, id);
    expect(confirmed).toMatchObject({ status: "ok", additionCount: 1, taskCount: 1 });
    expect(await port.confirm(TEACHER, DOCUMENT, id)).toEqual({ status: "conflict" });

    // An addition made after the confirmation stays out of the copy.
    expect((await records.addAddition(TEACHER, DOCUMENT, id, "Kasnija dopuna.")).status).toBe("ok");
    const file = await port.minutes(TEACHER, DOCUMENT, id);
    expect(file).toMatchObject({
      status: "ok",
      answer: null,
      copy: {
        heldOn: "2026-11-18",
        heldAt: null,
        revision: 1,
        topic: "Izmišljena struktura rada",
        agreement: "Dodati zaključak do petka.",
        tasks: [{ text: "Dopuniti uvod.", kind: "student_task", dueOn: "2026-12-20" }],
      },
    });
    expect(file.status === "ok" && file.copy.additions.map((a) => a.text)).toEqual([
      "Prva dopuna.",
    ]);
    expect(await port.listConfirmations(TEACHER, DOCUMENT)).toMatchObject({
      status: "ok",
      confirmations: [{ recordId: id, additionCount: 1, taskCount: 1 }],
    });
    for (const token of [STUDENT, OTHER_STUDENT, OTHER_TENANT]) {
      expect(await port.minutes(token, DOCUMENT, id)).toEqual({ status: "not_found" });
    }

    // The student's answer comes into the file once given.
    expect(
      await records.answer(STUDENT, DOCUMENT, id, {
        state: "objected",
        objection: "Rok je prekratak.",
      }),
    ).toMatchObject({ status: "ok" });
    const answered = await port.minutes(TEACHER, DOCUMENT, id);
    expect(answered).toMatchObject({
      status: "ok",
      answer: { state: "objected", objection: "Rok je prekratak." },
    });
  } finally {
    await db.close();
  }
});
