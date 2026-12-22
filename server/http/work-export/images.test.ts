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
  const read = vi.fn(async () => Uint8Array.of(1));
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
  const read = vi.fn(async () => Uint8Array.of(1));
  const list = vi.fn(async () => ({ status: "not_found" as const }));
  const ports = { list, assignmentOfWork: async () => null };
  const load = workImageLoader(ports, teacher, read);
  await load("session", "other")(bindings);
  await load("session", documentId)([]);
  expect(list).not.toHaveBeenCalled();
  await load("session", documentId)(bindings);
  expect(list).toHaveBeenCalledTimes(1);
  expect(read).not.toHaveBeenCalled();
});
