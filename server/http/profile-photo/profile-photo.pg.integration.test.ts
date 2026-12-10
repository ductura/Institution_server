// SRV-SLIKA on the real database, through the port the routes use and the
// same reading of the image: every role keeps, reads and removes its own
// photo; another person of the same course, the same institution or another
// one sees neither the row nor the bytes, and removes nothing of it; a
// session that ended reaches nothing. Every person and institution is that of
// the shared pgTAP fixture; the images are invented 1x1 PNGs and a JPEG.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import { createProfilePhotoStore, type WithActor } from "../../database/index.ts";

import { readPhoto } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const VESNA = "A".repeat(43); // teacher of fak-a
const IVA = "C".repeat(43); // administrator of fak-a
const ANA = "D".repeat(43); // student of fak-a, in K1
const DORA = "E".repeat(43); // student of fak-a, in K1 with Ana
const TOMO = "J".repeat(43); // student of fak-b
const EXPIRED = "X".repeat(43); // Ana's old session
const UNKNOWN = "Z".repeat(43);
const VECTOR = JSON.parse(
  readFileSync(
    new URL("../../contracts/vectors/me.profile-photo-image.get.json", import.meta.url),
    "utf8",
  ),
) as { vectors: { name: string; response: { body: unknown } }[] };
const PNG_BASE64 = VECTOR.vectors.find((v) => v.name === "png")!.response.body as string;
/** A minimal JPEG frame, 3x2, with an invented Exif segment that is dropped. */
const segment = (marker: number, data: Buffer) => {
  const head = Buffer.alloc(4);
  head[0] = 0xff;
  head[1] = marker;
  head.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([head, data]);
};
const FRAME = Buffer.alloc(15);
FRAME[0] = 8;
FRAME.writeUInt16BE(2, 1);
FRAME.writeUInt16BE(3, 3);
FRAME[5] = 3;
const JPEG_BASE64 = Buffer.concat([
  Buffer.from("ffd8", "hex"),
  segment(0xe1, Buffer.from("Exif\0\0GPS IZMISLJENO", "latin1")),
  segment(0xc0, FRAME),
  segment(0xda, Buffer.from("03010002110311003f00", "hex")),
  Buffer.from("0102ffd9", "hex"),
]).toString("base64");

it("keeps each person's photo to that person, in every role", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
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
    const store = createProfilePhotoStore(withActor);
    const png = readPhoto(PNG_BASE64);
    const jpeg = readPhoto(JPEG_BASE64);
    if (png.status !== "ok" || jpeg.status !== "ok") throw new Error("the test images must read");
    expect(jpeg.photo).toMatchObject({ mediaType: "image/jpeg", width: 3, height: 2 });
    expect(jpeg.photo.bytes.includes(Buffer.from("Exif"))).toBe(false);

    expect(await store.read(ANA)).toEqual({ status: "ok", photo: null });
    const ana = await store.put(ANA, png.photo);
    expect(ana).toMatchObject({
      status: "ok",
      photo: { mediaType: "image/png", width: 1, height: 1, bytes: png.photo.bytes.length },
    });
    if (ana.status !== "ok") throw new Error("Ana's photo must be kept");
    const hash = ana.photo.sha256;
    for (const token of [VESNA, IVA, TOMO]) {
      expect((await store.put(token, jpeg.photo)).status).toBe("ok");
    }

    expect(await store.read(ANA)).toEqual({ status: "ok", photo: ana.photo });
    const bytes = await store.bytes(ANA, hash);
    expect(bytes.status).toBe("ok");
    if (bytes.status === "ok") expect(bytes.bytes.equals(png.photo.bytes)).toBe(true);

    // Nobody else: the same course, the institution's administrator, another institution.
    expect(await store.read(DORA)).toEqual({ status: "ok", photo: null });
    for (const token of [DORA, IVA, VESNA, TOMO]) {
      expect(await store.bytes(token, hash)).toEqual({ status: "not_found" });
    }
    expect(await store.bytes(ANA, "0".repeat(64))).toEqual({ status: "not_found" });
    expect(await store.bytes(ANA, hash.toUpperCase())).toEqual({ status: "not_found" });

    // Dora removes hers (none), never Ana's.
    expect(await store.remove(DORA)).toEqual({ status: "ok" });
    expect(await store.read(ANA)).toEqual({ status: "ok", photo: ana.photo });

    // No live session reaches anything.
    for (const token of [EXPIRED, UNKNOWN]) {
      expect(await store.read(token)).toEqual({ status: "unauthorized" });
      expect(await store.bytes(token, hash)).toEqual({ status: "unauthorized" });
      expect(await store.put(token, png.photo)).toEqual({ status: "unauthorized" });
      expect(await store.remove(token)).toEqual({ status: "unauthorized" });
    }

    // The table refuses what the port lets through: a size over 4096 pixels.
    expect(await store.put(ANA, { ...png.photo, width: 4097 })).toEqual({
      status: "invalid_input",
    });

    // A replacement takes the place of the old one; the old address is gone.
    const replaced = await store.put(ANA, jpeg.photo);
    expect(replaced).toMatchObject({ status: "ok", photo: { mediaType: "image/jpeg" } });
    expect(await store.bytes(ANA, hash)).toEqual({ status: "not_found" });

    expect(await store.remove(ANA)).toEqual({ status: "ok" });
    expect(await store.read(ANA)).toEqual({ status: "ok", photo: null });
    expect(await store.remove(ANA)).toEqual({ status: "ok" });
    // The others keep theirs.
    expect((await store.read(VESNA)).status).toBe("ok");
    expect(await store.read(VESNA)).not.toEqual({ status: "ok", photo: null });
  } finally {
    await db.close();
  }
});
