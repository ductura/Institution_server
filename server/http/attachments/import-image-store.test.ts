// UVOZ-SLIKA-SRV: the store of the DOCX import names a work by its document id, but attachments
// are kept by assignment. The store must resolve the assignment of the caller's own work and
// hand the attachment RPC that id, never the document id. Invented values, a scripted
// transaction and a real temporary directory.
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, it } from "vitest";

import type { WithActor } from "../../database/index.ts";

import { createImportImageStoreFor } from "./index.ts";
import { CLEAN_PNG } from "./metadata.fixture.ts";

const DOCUMENT = "izmisljeni-rad-0001";
const ASSIGNMENT = "00000000-0000-4000-8000-000000000020";
const ATTACHMENT = "00000000-0000-4000-8000-000000000010";
const OWNER = "A".repeat(43);

let directory: string | undefined;
afterEach(async () => {
  if (directory !== undefined) await rm(directory, { recursive: true });
  directory = undefined;
});

async function fixture() {
  directory = await mkdtemp(join(tmpdir(), "ductura-import-images-"));
  const calls: { sql: string; args: readonly unknown[] }[] = [];
  const withActor: WithActor = (token, run) =>
    run({
      async query<Row>(sql: string, values?: readonly unknown[]) {
        const args = values ?? [];
        calls.push({ sql, args });
        if (token !== OWNER) throw Object.assign(new Error("no relation"), { code: "ZD403" });
        if (sql.includes("student_workspace")) {
          const rows = args[0] === DOCUMENT ? [{ assignmentId: ASSIGNMENT }] : [];
          return { rows: rows as Row[], rowCount: rows.length };
        }
        if (sql.includes("add_attachment_origin")) {
          return { rows: [{ attachmentId: args[0], created: true } as Row], rowCount: 1 };
        }
        // add_work_attachment: only the assignment id is a work the caller may add to.
        if (args[0] !== ASSIGNMENT) throw Object.assign(new Error("not an id"), { code: "ZD403" });
        const row = {
          id: ATTACHMENT,
          mediaType: args[1],
          byteSize: args[2],
          sha256: args[3],
          storageRef: args[4],
          pixelWidth: args[5],
          pixelHeight: args[6],
          createdAt: new Date("2026-12-18T10:00:00.000Z"),
          created: true,
        };
        return { rows: [row as Row], rowCount: 1 };
      },
    });
  const env: NodeJS.ProcessEnv = {};
  env.DUCTURA_ATTACHMENT_DIRECTORY = directory;
  const store = createImportImageStoreFor({ withActor }, env, directory);
  return { store, calls };
}

it("stores the picture under the assignment of the work, not under its document id", async () => {
  const { store, calls } = await fixture();
  const stored = await store(OWNER, DOCUMENT, CLEAN_PNG);
  expect(stored).toEqual({
    attachmentId: ATTACHMENT,
    attachmentSha256: createHash("sha256").update(CLEAN_PNG).digest("hex"),
  });
  const add = calls.find((call) => call.sql.includes("add_work_attachment"));
  expect(add?.args[0]).toBe(ASSIGNMENT);
  // The picture of an imported document is noted as one added by hand is (TEH-88).
  expect(calls.find((call) => call.sql.includes("add_attachment_origin"))?.args).toEqual([
    ATTACHMENT,
    stored?.attachmentSha256,
    null,
    [],
  ]);
  expect(calls.some((call) => call.args[0] === DOCUMENT && call.sql.includes("add_work"))).toBe(
    false,
  );
  expect(await readdir(directory!)).toHaveLength(1);
});

it("stores nothing for a work that is not the caller's own or for another caller", async () => {
  const { store } = await fixture();
  expect(await store(OWNER, "tudji-rad-0002", CLEAN_PNG)).toBeNull();
  expect(await store("B".repeat(43), DOCUMENT, CLEAN_PNG)).toBeNull();
  expect(await store(OWNER, DOCUMENT, Uint8Array.from([1, 2, 3]))).toBeNull();
  expect(await readdir(directory!)).toHaveLength(0);
});

it("lets a failing store through as an error, not as a refusal", async () => {
  const failing: WithActor = () => Promise.reject(new Error("izmišljena greška"));
  const store = createImportImageStoreFor({ withActor: failing }, {}, tmpdir());
  await expect(store(OWNER, DOCUMENT, CLEAN_PNG)).rejects.toThrow("izmišljena");
});
