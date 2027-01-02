// TEH-150, over real files in a temporary directory and an invented list.
import { createHash, randomUUID } from "node:crypto";
import { appendFile, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createStoredFiles } from "../../database/index.ts";
import { createLogger } from "../../log/index.ts";

import {
  checkStoredFiles,
  createStoredFileCheckWorker,
  STORED_FILE_ALARM_EVENT,
  STORED_FILE_REFS_MAX,
} from "./index.ts";

const NOW = new Date("2027-01-10T05:30:00.000Z");
let directory: string;
beforeEach(async () => void (directory = await mkdtemp(join(tmpdir(), "stored-files-"))));
afterEach(() => rm(directory, { recursive: true, force: true }));

type Row = { ref: string; sha256: string; byteSize: number };

async function store(text: string): Promise<Row> {
  const bytes = Buffer.from(text);
  const ref = randomUUID();
  await writeFile(join(directory, ref), bytes);
  return {
    ref,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    byteSize: bytes.length,
  };
}

function database(rows: Row[]) {
  const sorted = [...rows].sort((a, b) => (a.ref < b.ref ? -1 : 1));
  return vi.fn(async (_sql: string, [after, limit]: [string | null, number]) => ({
    rows: sorted.filter((row) => after === null || row.ref > after).slice(0, limit),
  }));
}
const files = { read: (ref: string) => readFile(join(directory, ref)) };
const stored = (query: ReturnType<typeof database>, page = 2) =>
  createStoredFiles({ query } as never, page);

it("finds a file changed on purpose, and only that one", async () => {
  const rows = await Promise.all(["slika", "prilog", "crtež", "pregled", "tablica"].map(store));
  const query = database(rows);
  expect(await checkStoredFiles(stored(query), files)).toEqual({
    checked: 5,
    changed: 0,
    missing: 0,
    unreadable: 0,
    refs: [],
  });
  expect(query).toHaveBeenCalledTimes(3);

  // The same length: only the sum tells.
  await writeFile(join(directory, rows[1]!.ref), "prilok");
  expect(await checkStoredFiles(stored(query), files)).toMatchObject({
    checked: 5,
    changed: 1,
    refs: [rows[1]!.ref],
  });
});

it("tells a longer, a lost and an unreadable file apart", async () => {
  const rows = await Promise.all(["jedan", "dva", "tri", "četiri"].map(store));
  await appendFile(join(directory, rows[0]!.ref), "!");
  await unlink(join(directory, rows[1]!.ref));
  const read = (ref: string) =>
    ref === rows[2]!.ref ? Promise.reject(new Error("secret path")) : files.read(ref);
  const report = await checkStoredFiles(stored(database(rows)), { read });
  expect(report).toMatchObject({ checked: 4, changed: 1, missing: 1, unreadable: 1 });
  expect([...report.refs].sort()).toEqual(
    rows
      .slice(0, 3)
      .map((row) => row.ref)
      .sort(),
  );
});

it("writes one alarm with the references and nothing of the content, once a week", async () => {
  const rows = await Promise.all(
    Array.from({ length: STORED_FILE_REFS_MAX + 3 }, (_, at) => store(`tajni sadržaj ${at}`)),
  );
  await Promise.all(rows.map((row) => unlink(join(directory, row.ref))));
  const lines: string[] = [];
  const query = database(rows);
  const worker = createStoredFileCheckWorker({
    stored: stored(query, 500),
    files,
    log: createLogger((_level, line) => void lines.push(line)),
    now: () => NOW,
  });
  await worker.runPass();
  await worker.runPass();
  expect(query).toHaveBeenCalledTimes(1);
  const [alarm, run] = lines.map((line) => JSON.parse(line) as Record<string, never>);
  expect(lines).toHaveLength(2);
  expect(alarm).toMatchObject({
    level: "error",
    event: STORED_FILE_ALARM_EVENT,
    fields: { checked: 23, changed: 0, missing: 23, unreadable: 0 },
  });
  const refs = (alarm as unknown as { fields: { refs: string[] } }).fields.refs;
  expect(refs).toHaveLength(STORED_FILE_REFS_MAX);
  // The log keeps them readable: an operator looks for these files in a backup.
  expect(rows.map((row) => row.ref)).toEqual(expect.arrayContaining(refs));
  expect(run).toMatchObject({ event: "worker.stored_file_check.run", fields: { count: 23 } });
  expect(lines.join()).not.toContain("tajni");
});

it("stays silent when every file is as recorded", async () => {
  const log = vi.fn();
  const query = database([await store("slika")]);
  await createStoredFileCheckWorker({
    stored: stored(query),
    files,
    log,
    now: () => NOW,
  }).runPass();
  expect(log.mock.calls.map(([level, event]) => `${level} ${event}`)).toEqual([
    "info worker.stored_file_check.run",
  ]);
});

it("counts a failed list as a failed run, tried again, without its detail", async () => {
  const log = vi.fn();
  const query = vi.fn(async () => {
    throw new Error("secret detail");
  });
  const worker = createStoredFileCheckWorker({
    stored: stored(query as never),
    files,
    log,
    now: () => NOW,
  });
  await worker.runPass();
  await worker.runPass();
  expect(log.mock.calls.map(([level, event]) => `${level} ${event}`)).toEqual(
    Array(2).fill("warn worker.stored_file_check.failed"),
  );
  expect(JSON.stringify(log.mock.calls)).not.toContain("secret detail");
});

it("stops between two files when the worker stops", async () => {
  const rows = await Promise.all(["jedan", "dva", "tri"].map(store));
  const abort = new AbortController();
  const read = vi.fn(async (ref: string) => {
    abort.abort();
    return files.read(ref);
  });
  await expect(checkStoredFiles(stored(database(rows)), { read }, abort.signal)).rejects.toThrow();
  expect(read).toHaveBeenCalledTimes(1);
});
