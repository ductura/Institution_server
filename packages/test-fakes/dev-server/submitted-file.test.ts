// R-94 on the dev fake server: only the issued PDF or the canonical file of a live submission is the
// submitted work. Another file is 404 with reason other_file for a reader of the work, and the plain
// 404 for everyone else and for an unknown work (C-23).
import { createHash } from "node:crypto";

import type { TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { expect, it } from "vitest";

import { ROUTES } from "../../../server/contracts/index.ts";
import { createState, IDS } from "./index.ts";
import { issuedPdf } from "./teacher-routes.ts";
import { send, signIn } from "./testing.ts";

const NOT_FOUND = ROUTES.find((route) => route.id === "work.submitted-file.get")!.errors.find(
  (e) => e.status === 404,
)!;
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const PDF = sha(issuedPdf());
const url = (documentId: string, hash: string) =>
  `/api/v1/works/${documentId}/submitted-files/${hash}`;

it("knows the issued PDF and the canonical file of a live submission", async () => {
  const state = createState();
  const teacher = await signIn(state, "nastavnik");
  const student = await signIn(state, "student");

  const before = await send(state, url(IDS.document, PDF), { headers: teacher });
  expect(before.status).toBe(404);
  expect(before.json).toMatchObject({ reason: "other_file" });

  const work = state.works.find((w) => w.documentId === IDS.document)!;
  work.submittedAt = "2026-10-01T10:00:00.000Z";
  work.submittedDocument = work.document;
  const canonical = sha(Buffer.from(work.document, "base64"));
  for (const headers of [teacher, student]) {
    for (const hash of [PDF, canonical]) {
      const known = await send(state, url(IDS.document, hash), { headers });
      expect(known.status).toBe(200);
      expect(known.json).toEqual({ revision: work.revision });
    }
  }
  const other = await send(state, url(IDS.document, sha(Buffer.from("druga datoteka"))), {
    headers: teacher,
  });
  expect(other.status).toBe(404);
  expect(Value.Check(NOT_FOUND.body as TSchema, other.json)).toBe(true);
  expect(other.json).toMatchObject({ reason: "other_file" });
});

it("gives no reason for a work the caller cannot read, and 422 for a malformed hash", async () => {
  const state = createState();
  const teacher = await signIn(state, "nastavnik");
  const unknown = await send(state, url("izmisljeni-nepostojeci-rad", PDF), { headers: teacher });
  expect(unknown.status).toBe(404);
  expect(unknown.json).not.toHaveProperty("reason");
  expect((await send(state, url(IDS.document, "ABC"), { headers: teacher })).status).toBe(422);
  expect((await send(state, url(IDS.document, PDF))).status).toBe(401);
});
