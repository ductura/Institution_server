// SRV-SLIKA on the dev fake server: put, get, the bytes under their hash, another
// hash, delete, a non-image and one photo per account. All values are invented.
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { createState } from "./index.ts";
import { send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const PATH = "/api/v1/me/profile-photo";

// An invented 3x2 PNG: the signature, an IHDR and filler (the fake reads no more).
const PNG_BYTES = Buffer.concat([
  Buffer.from("89504e470d0a1a0a", "hex"),
  Buffer.from("0000000d49484452", "hex"),
  Buffer.from("0000000300000002", "hex"),
  Buffer.alloc(12, 1),
]);
const HASH = createHash("sha256").update(PNG_BYTES).digest("hex");
const body = (bytes: Buffer) => ({ imageBase64: bytes.toString("base64") });

const put = (state: ReturnType<typeof createState>, headers: object, bytes: Buffer) =>
  send(state, PATH, {
    method: "PUT",
    headers: headers as Record<string, string>,
    body: body(bytes),
  });

describe("me.profile-photo on the dev fake server", () => {
  it("keeps a photo, serves its bytes under the hash and removes it", async () => {
    const state = createState();
    const student = { ...(await signIn(state, "student")), ...ORIGIN };
    expect((await send(state, PATH, { headers: student })).json).toEqual({ photo: null });

    const written = await put(state, student, PNG_BYTES);
    const photo = (written.json as { photo: Record<string, unknown> }).photo;
    expect(written.status).toBe(200);
    expect(photo).toMatchObject({
      url: `${PATH}/${HASH}`,
      mediaType: "image/png",
      width: 3,
      height: 2,
      sha256: HASH,
      bytes: PNG_BYTES.length,
    });
    expect((await send(state, PATH, { headers: student })).json).toEqual({ photo });

    const image = await send(state, `${PATH}/${HASH}`, { headers: student });
    expect(image.status).toBe(200);
    expect(image.json).toBe(PNG_BYTES.toString("base64"));
    expect(image.headers).toMatchObject({
      "content-type": "image/png",
      "cache-control": "private, max-age=31536000, immutable",
      etag: `"${HASH}"`,
      "x-content-type-options": "nosniff",
    });
    expect((await send(state, `${PATH}/${"0".repeat(64)}`, { headers: student })).status).toBe(404);

    const removed = await send(state, PATH, { method: "DELETE", headers: student });
    expect(removed.status).toBe(204);
    expect((await send(state, PATH, { method: "DELETE", headers: student })).status).toBe(204);
    expect((await send(state, PATH, { headers: student })).json).toEqual({ photo: null });
    expect((await send(state, `${PATH}/${HASH}`, { headers: student })).status).toBe(404);
  });

  it("accepts a JPEG and refuses anything that is not an image", async () => {
    const state = createState();
    const student = { ...(await signIn(state, "student")), ...ORIGIN };
    const jpeg = Buffer.from("ffd8ffe000104a464946", "hex");
    const ok = await put(state, student, jpeg);
    expect([ok.status, (ok.json as { photo: { mediaType: string } }).photo.mediaType]).toEqual([
      200,
      "image/jpeg",
    ]);
    const refused = await put(state, student, Buffer.from("<svg></svg>"));
    expect([refused.status, (refused.json as { code?: string }).code]).toEqual([
      422,
      "invalid_input",
    ]);
  });

  it("answers 401 without a session", async () => {
    const state = createState();
    expect((await send(state, PATH)).status).toBe(401);
  });

  it("a second person does not see the first person's photo", async () => {
    const state = createState();
    const a = { ...(await signIn(state, "student")), ...ORIGIN };
    const b = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
    expect((await put(state, a, PNG_BYTES)).status).toBe(200);
    expect((await send(state, PATH, { headers: b })).json).toEqual({ photo: null });
    expect((await send(state, `${PATH}/${HASH}`, { headers: b })).status).toBe(404);
  });
});
