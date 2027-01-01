import { expect, it, vi } from "vitest";
import { workImageLoader } from "./images.ts";
const file = {
  id: "photo",
  sha256: "hash",
  byteSize: 1,
  mediaType: "image/png" as const,
  storageRef: "ref",
  pixelWidth: 1,
  pixelHeight: 1,
  createdAt: "now",
  blurred: false,
};
const documentId = "work";
const assignmentId = "task";
const studentId = "owner";
const work = {
  documentId,
  assignmentId,
  studentId,
  studentName: null,
  state: "predano" as const,
  prevDocumentId: null,
  nextDocumentId: null,
};
const teacher = { get: async () => ({ status: "ok" as const, work }) };
const bindings = [
  { id: "photo", sha256: "hash" },
  { id: "foreign", sha256: "hash" },
  { id: "svg", sha256: "hash" },
  { id: "wrong", sha256: "wrong" },
];

it.each([true, false])("reads only matching PNG/JPEG from the exact work (own=%s)", async (own) => {
  const list = vi.fn(async () => ({
    status: "read" as const,
    attachments: [
      file,
      { ...file, id: "svg", mediaType: "image/svg+xml" as const },
      { ...file, id: "wrong" },
    ],
  }));
  const read = vi.fn(async () => ({ bytes: Uint8Array.of(1) }));
  const load = workImageLoader(
    { assignmentOfWork: async () => (own ? assignmentId : null), list },
    teacher,
    read,
  );
  const images = await load("session", documentId)([...bindings, ...bindings]);
  expect(list).toHaveBeenCalledWith("session", assignmentId, own ? null : studentId);
  expect(read).toHaveBeenCalledExactlyOnceWith("session", "photo");
  expect([...images.keys()]).toEqual(["photo"]);
});

it("never loads bytes on scope mismatch, refusal, or missing bindings", async () => {
  const read = vi.fn(async () => ({ bytes: Uint8Array.of(1) }));
  const list = vi.fn(async () => ({ status: "not_found" as const }));
  const ports = { list, assignmentOfWork: async () => null };
  // The teacher port answers for exactly the work asked for, or not at all.
  const exact = {
    get: async (_token: string, asked: string) =>
      asked === documentId ? { status: "ok" as const, work } : { status: "not_found" as const },
  };
  const load = workImageLoader(ports, exact, read);
  await load("session", "other")(bindings);
  await load("session", documentId)([]);
  expect(list).not.toHaveBeenCalled();
  await load("session", documentId)(bindings);
  expect(list).toHaveBeenCalledTimes(1);
  expect(read).not.toHaveBeenCalled();
});

it.each([
  ["the image without its metadata", Uint8Array.of(1), 1],
  ["more bytes than recorded", Uint8Array.of(1, 2, 3), 0],
  ["no bytes", new Uint8Array(), 0],
])("keeps an image only up to its recorded size: %s", async (_name, bytes, kept) => {
  const load = workImageLoader(
    {
      assignmentOfWork: async () => null,
      list: async () => ({ status: "read" as const, attachments: [{ ...file, byteSize: 2 }] }),
    },
    teacher,
    async () => ({ bytes }),
  );
  expect((await load("session", documentId)(bindings)).size).toBe(kept);
});

it("reads the images of a work asked for by the label it had before", async () => {
  const list = vi.fn(async () => ({ status: "read" as const, attachments: [file] }));
  const load = workImageLoader({ assignmentOfWork: async () => null, list }, teacher, async () => ({
    bytes: Uint8Array.of(1),
  }));
  expect((await load("session", "label")(bindings)).size).toBe(1);
  expect(list).toHaveBeenCalledWith("session", assignmentId, studentId);
});

it("gives the export the blurred copy a reader is served, with the hash recorded for the copy", async () => {
  const copy = { ...file, byteSize: 3, blurred: true };
  const load = workImageLoader(
    {
      assignmentOfWork: async () => null,
      list: async () => ({ status: "read" as const, attachments: [copy] }),
    },
    teacher,
    async () => ({ bytes: Uint8Array.of(7, 8, 9), servedSha256: "copy" }),
  );
  const images = await load("session", documentId)(bindings);
  expect(images.get("photo")).toEqual({
    bytes: Uint8Array.of(7, 8, 9),
    servedSha256: "copy",
  });
});
