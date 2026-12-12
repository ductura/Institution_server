// PRAVO-IZVOZ-USTANOVA (M10.6-P02): the export job of an institution's exit.
// It reads every source of the closed list through the operator's reader,
// page by page in the order of each table's key, and writes one JSON line per
// row, {"source":"schema.table","row":{…}}, into data/class-NN.jsonl of the
// row's data class (1 to 30; a class with no source is an empty file, so the
// recipient tells "none" from "left out"). Then it builds the manifest
// ductura-institution-exit-v1, checks it with the contract's own reader,
// writes it with its SHA-256 beside it and finishes the exit: ready with the
// hash, or failed with a closed code. The job only reads the database; it
// never deletes or changes a row of the institution.
//
// The run names itself to the database by its start (started_at): a run left
// behind and taken over by a new start can no longer finish the exit, and it
// writes only into its own directory (storage.ts). A new run that finds a
// whole package a crashed run wrote, but never recorded, finishes the exit
// with that package's hash instead of reading everything again.
//
// Each page is its own transaction (withActor is READ COMMITTED), so the
// package is the institution's data as each page found it while the job ran,
// not one snapshot; a row added during the run behind the key already read is
// in the next exit. The row JSON is the database's own text, written as it
// came, never parsed and written again.
import { createHash } from "node:crypto";

import {
  checkInstitutionExitManifestV1,
  INSTITUTION_EXIT_ACTOR_V1,
  INSTITUTION_EXIT_CLASS_COUNT,
  INSTITUTION_EXIT_SCHEMA_V1,
  type InstitutionExitFileV1,
  type InstitutionExitManifestV1,
} from "../../contracts/index.ts";
import type {
  InstitutionExitFailure,
  InstitutionExitRow,
  InstitutionExitStore,
} from "../../database/index.ts";

import type { InstitutionExitStorage } from "./storage.ts";

/** Rows per page of the reader. */
export const INSTITUTION_EXIT_PAGE = 500;

export type InstitutionExitJobInput = {
  readonly store: InstitutionExitStore;
  readonly storage: InstitutionExitStorage;
  /** The operator's session; every read and the finish go through it. */
  readonly token: string;
  /** The exit as the start returned it (state running). */
  readonly exit: InstitutionExitRow;
  readonly now?: () => Date;
  readonly pageSize?: number;
};

export type InstitutionExitJobResult =
  | { readonly outcome: "ready"; readonly manifestSha256: string }
  | { readonly outcome: "failed"; readonly failureCode: InstitutionExitFailure }
  /** The finish itself was refused or failed; the exit stays running until a new start. */
  | { readonly outcome: "unfinished" };

/** data/class-NN.jsonl of a class number 1..30. */
export const classFile = (dataClass: number): string =>
  `data/class-${String(dataClass).padStart(2, "0")}.jsonl`;

class ReadFailed extends Error {}

/** Runs one exit to its end; never throws. */
export async function runInstitutionExit(
  input: InstitutionExitJobInput,
): Promise<InstitutionExitJobResult> {
  const { store, storage, token, exit } = input;
  const pageSize = input.pageSize ?? INSTITUTION_EXIT_PAGE;
  const now = input.now ?? (() => new Date());

  const startedAt = exit.startedAt;
  if (exit.state !== "running" || startedAt === null) return { outcome: "unfinished" };

  const finish = async (
    outcome: { manifestSha256: string } | { failureCode: InstitutionExitFailure },
  ): Promise<InstitutionExitJobResult> => {
    try {
      const done = await store.finish(token, exit.exitId, startedAt, outcome);
      if (done.status !== "ok") return { outcome: "unfinished" };
    } catch {
      return { outcome: "unfinished" };
    }
    return "manifestSha256" in outcome
      ? { outcome: "ready", manifestSha256: outcome.manifestSha256 }
      : { outcome: "failed", failureCode: outcome.failureCode };
  };

  let writer: Awaited<ReturnType<InstitutionExitStorage["open"]>>;
  try {
    const found = await storage.finished(exit.exitId);
    if (found !== null) return finish({ manifestSha256: found });
    writer = await storage.open(exit.exitId);
  } catch {
    return finish({ failureCode: "storage_failed" });
  }

  try {
    const listed = await store.sources(token);
    if (listed.status !== "ok") throw new ReadFailed();
    const files: InstitutionExitFileV1[] = [];
    for (let dataClass = 1; dataClass <= INSTITUTION_EXIT_CLASS_COUNT; dataClass += 1) {
      const path = classFile(dataClass);
      await writer.create(path);
      const hash = createHash("sha256");
      let byteLength = 0;
      let rowCount = 0;
      const sources = listed.sources
        .filter((s) => s.dataClass === dataClass)
        .map((s) => s.source)
        .sort();
      for (const source of sources) {
        const prefix = `{"source":${JSON.stringify(source)},"row":`;
        let after: readonly unknown[] | null = null;
        for (;;) {
          const page = await store.rows(token, exit.exitId, source, after, pageSize);
          if (page.status !== "ok") throw new ReadFailed();
          if (page.rows.length === 0) break;
          let text = "";
          for (const row of page.rows) text += `${prefix}${row.json}}\n`;
          await writer.append(path, text);
          hash.update(text, "utf8");
          byteLength += Buffer.byteLength(text, "utf8");
          rowCount += page.rows.length;
          if (page.rows.length < pageSize) break;
          after = page.rows.at(-1)!.key;
        }
      }
      files.push({ path, dataClass, rowCount, byteLength, sha256: hash.digest("hex") });
    }
    const manifest: InstitutionExitManifestV1 = {
      manifestSchema: INSTITUTION_EXIT_SCHEMA_V1,
      exitId: exit.exitId,
      institutionId: exit.institutionId,
      writtenRequestRef: exit.writtenRequestRef,
      recipientLabel: exit.recipientLabel,
      startedBy: INSTITUTION_EXIT_ACTOR_V1,
      generatedAt: now().toISOString(),
      deletesNothing: true,
      files,
    };
    if (!checkInstitutionExitManifestV1(manifest).ok) {
      await writer.abort();
      return finish({ failureCode: "manifest_invalid" });
    }
    const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
    const manifestSha256 = createHash("sha256").update(manifestJson, "utf8").digest("hex");
    try {
      await writer.commit(manifestJson, manifestSha256);
    } catch {
      await writer.abort();
      return finish({ failureCode: "storage_failed" });
    }
    return finish({ manifestSha256 });
  } catch (error) {
    await writer.abort();
    return finish({ failureCode: error instanceof ReadFailed ? "read_failed" : "storage_failed" });
  }
}
