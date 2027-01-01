// SRV-NF6-SIFRA on the dev fake server: the sealed note comes back byte for
// byte, needs the key its owner keeps now, is 404 for anyone else, and goes
// with the key; a key is set once and rewrapped only under its version.
// Invented bytes only.
import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const NOTE = `/api/v1/works/${IDS.document}/sealed-self-note`;
const KEY = "/api/v1/me/self-note-key";
const B64 = (byte: number, length: number) => Buffer.alloc(length, byte).toString("base64url");
const KEY_ID = "6f1e2d3c-4b5a-4968-8776-6554433221a1";
const KEY_BODY = {
  v: 1,
  keyId: KEY_ID,
  kdf: { alg: "PBKDF2-SHA-256", iterations: 600000 },
  phrase: { salt: B64(1, 16), iv: B64(2, 12), ct: B64(3, 48) },
  recovery: { salt: B64(4, 16), iv: B64(5, 12), ct: B64(6, 48) },
};
const SEALED = { v: 1, keyId: KEY_ID, iv: B64(7, 12), ct: B64(8, 1296) };

describe("sealed note to self", () => {
  it("keeps the ciphertext unchanged for the owner under the current key", async () => {
    const state = createState();
    const student = { ...(await signIn(state, "student")), ...ORIGIN };
    const other = { ...(await signIn(state, "student-2")), ...ORIGIN };
    const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };

    const early = await send(state, NOTE, {
      method: "PUT",
      headers: student,
      body: { sealed: SEALED },
    });
    expect(early.status).toBe(409);

    const set = await send(state, KEY, {
      method: "PUT",
      headers: student,
      body: { ...KEY_BODY, ifVersion: null },
    });
    expect(contractProblems("profile.self-note-key.put", set)).toEqual([]);
    expect(set.json).toMatchObject({ key: { ...KEY_BODY, version: 1 } });
    const again = await send(state, KEY, {
      method: "PUT",
      headers: student,
      body: { ...KEY_BODY, ifVersion: null },
    });
    expect(again.status).toBe(409);
    const stale = await send(state, KEY, {
      method: "PUT",
      headers: student,
      body: { ...KEY_BODY, ifVersion: 2 },
    });
    expect(stale.status).toBe(409);
    const rewrapped = await send(state, KEY, {
      method: "PUT",
      headers: student,
      body: { ...KEY_BODY, phrase: { ...KEY_BODY.phrase, salt: B64(9, 16) }, ifVersion: 1 },
    });
    expect(rewrapped.json).toMatchObject({ key: { version: 2, keyId: KEY_ID } });
    expect((await send(state, KEY, { headers: other })).json).toEqual({ key: null });

    const put = await send(state, NOTE, {
      method: "PUT",
      headers: student,
      body: { sealed: SEALED },
    });
    expect(contractProblems("work.sealed-self-note.put", put)).toEqual([]);
    expect(put.json).toMatchObject({ note: { sealed: SEALED } });
    expect((await send(state, NOTE, { headers: student })).json).toMatchObject({
      note: { sealed: SEALED },
    });
    expect((await send(state, NOTE, { headers: teacher })).status).toBe(404);
    expect((await send(state, NOTE, { headers: other })).status).toBe(404);
    const otherKey = await send(state, NOTE, {
      method: "PUT",
      headers: student,
      body: { sealed: { ...SEALED, keyId: "6f1e2d3c-4b5a-4968-8776-6554433221d1" } },
    });
    expect(otherKey.status).toBe(409);

    await send(state, `/api/v1/works/${IDS.document}/reading-place`, {
      method: "PUT",
      headers: student,
      body: { place: { nodeId: "1f0e2d3c-4b5a-4968-8776-655443322110", offset: 4 } },
    });
    const gone = await send(state, KEY, { method: "DELETE", headers: student });
    expect(gone.json).toEqual({ key: null });
    expect((await send(state, NOTE, { headers: student })).json).toMatchObject({
      note: null,
      readingPlace: { place: { offset: 4 } },
    });
  });
});

// SRV-NF6-SIFRA-2 (S2): starting over only under the key and version named.
describe("checked start over", () => {
  it("deletes nothing under another key, a stale version or a malformed name", async () => {
    const state = createState();
    const student = { ...(await signIn(state, "student")), ...ORIGIN };
    const other = { ...(await signIn(state, "student-2")), ...ORIGIN };
    const checked = (search: string) => `${KEY}/${search}`;
    await send(state, KEY, {
      method: "PUT",
      headers: student,
      body: { ...KEY_BODY, ifVersion: null },
    });
    await send(state, NOTE, { method: "PUT", headers: student, body: { sealed: SEALED } });

    for (const [target, status] of [
      [`6f1e2d3c-4b5a-4968-8776-6554433221d1`, 409],
      [`${KEY_ID}?ifVersion=2`, 409],
      [`${KEY_ID.toUpperCase()}`, 422],
      [`${KEY_ID}?ifVersion=0`, 422],
      [`${KEY_ID}?drugo=1`, 422],
    ] as const) {
      const refused = await send(state, checked(target), { method: "DELETE", headers: student });
      expect(refused.status, target).toBe(status);
    }
    const foreign = await send(state, checked(KEY_ID), { method: "DELETE", headers: other });
    expect(foreign.status).toBe(409);
    expect((await send(state, NOTE, { headers: student })).json).toMatchObject({
      note: { sealed: SEALED },
    });

    const gone = await send(state, checked(`${KEY_ID}?ifVersion=1`), {
      method: "DELETE",
      headers: student,
    });
    expect(contractProblems("profile.self-note-key-checked.delete", gone)).toEqual([]);
    expect(gone.json).toEqual({ key: null });
    expect((await send(state, NOTE, { headers: student })).json).toMatchObject({ note: null });
    const again = await send(state, checked(KEY_ID), { method: "DELETE", headers: student });
    expect(again.status).toBe(409);
  });
});

// IDE-R1: the sealed notes at the holes of the work.
describe("sealed notes at the holes of the work", () => {
  const NOTES = `/api/v1/works/${IDS.document}/sealed-hole-notes`;
  const noteId = (n: number) => `7d3c2b1a-0f9e-4d8c-9b7a-${String(n).padStart(12, "0")}`;
  const HOLE = { v: 1, keyId: KEY_ID, iv: B64(7, 12), ct: B64(8, 4112) };

  it("written on one device are read on another, by their owner alone", async () => {
    const state = createState();
    const deviceA = { ...(await signIn(state, "student")), ...ORIGIN };
    const deviceB = { ...(await signIn(state, "student")), ...ORIGIN };
    const other = { ...(await signIn(state, "student-2")), ...ORIGIN };
    const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
    const put = (n: number, sealed: object = HOLE, headers: Record<string, string> = deviceA) =>
      send(state, `${NOTES}/${noteId(n)}`, { method: "PUT", headers, body: { sealed } });
    const remove = (n: number, headers: Record<string, string> = deviceB) =>
      send(state, `${NOTES}/${noteId(n)}`, { method: "DELETE", headers });

    expect((await put(1)).status).toBe(409);
    await send(state, KEY, {
      method: "PUT",
      headers: deviceA,
      body: { ...KEY_BODY, ifVersion: null },
    });
    const written = await put(1);
    expect(contractProblems("work.sealed-hole-note.put", written)).toEqual([]);
    expect(written.json).toMatchObject({ note: { noteId: noteId(1), sealed: HOLE } });
    const read = await send(state, NOTES, { headers: deviceB });
    expect(contractProblems("work.sealed-hole-notes.get", read)).toEqual([]);
    expect(read.json).toMatchObject({ notes: [{ noteId: noteId(1), sealed: HOLE }] });

    for (const stranger of [teacher, other]) {
      expect((await send(state, NOTES, { headers: stranger })).status).toBe(404);
      expect((await put(1, HOLE, stranger)).status).toBe(404);
      expect((await remove(1, stranger)).status).toBe(404);
    }
    const foreignKey = { ...HOLE, keyId: "6f1e2d3c-4b5a-4968-8776-6554433221d1" };
    expect((await put(1, foreignKey)).status).toBe(409);

    for (let n = 2; n <= 100; n += 1) expect((await put(n)).status).toBe(200);
    expect((await put(101)).status).toBe(422);
    expect((await put(1, { ...HOLE, ct: B64(9, 4112) })).status).toBe(200);

    const gone = await remove(1);
    expect(contractProblems("work.sealed-hole-note.delete", gone)).toEqual([]);
    expect(gone.json).toEqual({ deleted: true });
    expect((await remove(1)).json).toEqual({ deleted: false });
    expect((await put(101)).status).toBe(200);

    await send(state, KEY, { method: "DELETE", headers: deviceA });
    expect((await send(state, NOTES, { headers: deviceB })).json).toEqual({ notes: [] });
  });
});
