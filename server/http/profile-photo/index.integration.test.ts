// me.profile-photo.get, me.profile-photo-image.get, me.profile-photo.put and
// me.profile-photo.delete (SRV-SLIKA) on a real server with the real
// pipeline, over a fake store: the vectors, the headers of the bytes, that a
// refused body never reaches the store, that the type and size come from the
// bytes, that the location is dropped before the bytes are kept, and 503 for
// a throw. That each person reaches only their own photo is the database's
// (db/main/tests/326-profile-photo.sql and profile-photo.pg.integration.test.ts).
// Every image and value is invented.
import { readFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";

import { afterEach, describe, expect, it } from "vitest";

import type {
  ProfilePhotoPut,
  ProfilePhotoStore,
  StoredProfilePhoto,
} from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createProfilePhotoRoutes, readPhoto } from "./index.ts";

type Vector = {
  name: string;
  request: {
    headers?: Record<string, string>;
    params?: Record<string, string>;
    query?: Record<string, string>;
    body?: Record<string, unknown>;
    rawBody?: string;
  };
  response: { status: number; headers?: Record<string, string>; body: unknown };
};
const load = (id: string) =>
  (
    JSON.parse(
      readFileSync(new URL(`../../contracts/vectors/${id}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors;
const GET = load("me.profile-photo.get");
const IMAGE = load("me.profile-photo-image.get");
const PUT = load("me.profile-photo.put");
const DELETE = load("me.profile-photo.delete");
const ORIGIN = "https://ductura.example.invalid";
const vector = (list: Vector[], name: string) => list.find((v) => v.name === name)!;

const PNG = Buffer.from(vector(IMAGE, "png").response.body as string, "base64");
const PHOTO = (vector(GET, "photo").response.body as { photo: Record<string, unknown> }).photo;
const STORED: StoredProfilePhoto = {
  mediaType: "image/png",
  width: 1,
  height: 1,
  sha256: PHOTO.sha256 as string,
  bytes: PNG.length,
  updatedAt: PHOTO.updatedAt as string,
};

/** One PNG chunk: length, type, data and the CRC of type and data. */
const pngChunk = (type: string, data: Buffer) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typed = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed));
  return Buffer.concat([length, typed, crc]);
};
/** A grey PNG of the given size, with an optional text chunk. */
function png(width: number, height: number, text?: string): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    pngChunk("IHDR", header),
    ...(text === undefined ? [] : [pngChunk("tEXt", Buffer.from(text, "latin1"))]),
    pngChunk("IDAT", deflateSync(Buffer.alloc(height * (width + 1)))),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}
const segment = (marker: number, data: Buffer) => {
  const head = Buffer.alloc(4);
  head[0] = 0xff;
  head[1] = marker;
  head.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([head, data]);
};
/** A JPEG frame of the given size with an Exif segment holding invented GPS text. */
function jpegWithExif(width: number, height: number): Buffer {
  const frame = Buffer.alloc(15);
  frame[0] = 8;
  frame.writeUInt16BE(height, 1);
  frame.writeUInt16BE(width, 3);
  frame[5] = 3;
  return Buffer.concat([
    Buffer.from("ffd8", "hex"),
    segment(0xe1, Buffer.from("Exif\0\0GPS 45.8150N 15.9819E IZMISLJENO", "latin1")),
    segment(0xc0, frame),
    segment(0xda, Buffer.from("03010002110311003f00", "hex")),
    Buffer.from("0102030405", "hex"),
    Buffer.from("ffd9", "hex"),
  ]);
}

let running: Running | undefined;
const calls: unknown[][] = [];
let read: () => Promise<unknown> = async () => ({ status: "ok", photo: STORED });
let bytes: () => Promise<unknown> = async () => ({
  status: "ok",
  mediaType: "image/png",
  bytes: PNG,
});
let put: (write: ProfilePhotoPut) => Promise<unknown> = async () => ({
  status: "ok",
  photo: STORED,
});
let remove: () => Promise<unknown> = async () => ({ status: "ok" });

async function start(): Promise<string> {
  const store = {
    read: (...args: unknown[]) => (calls.push(["read", ...args]), read()),
    bytes: (...args: unknown[]) => (calls.push(["bytes", ...args]), bytes()),
    put: (token: string, write: ProfilePhotoPut) => (calls.push(["put", token, write]), put(write)),
    remove: (...args: unknown[]) => (calls.push(["remove", ...args]), remove()),
  } as unknown as ProfilePhotoStore;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createProfilePhotoRoutes({ store }),
  });
  return `http://127.0.0.1:${running.port}/api/v1/me/profile-photo`;
}

afterEach(async () => {
  calls.length = 0;
  read = async () => ({ status: "ok", photo: STORED });
  bytes = async () => ({ status: "ok", mediaType: "image/png", bytes: PNG });
  put = async () => ({ status: "ok", photo: STORED });
  remove = async () => ({ status: "ok" });
  await running?.close();
  running = undefined;
});

const send = (base: string, method: string, v: Vector, body?: unknown) =>
  fetch(base, {
    method,
    headers: v.request.headers ?? {},
    ...(method === "DELETE"
      ? {}
      : {
          body:
            body === undefined
              ? (v.request.rawBody ?? JSON.stringify(v.request.body))
              : JSON.stringify(body),
        }),
  });

async function expectProblem(got: Response, v: Vector) {
  expect(got.status).toBe(v.response.status);
  expect(await got.json()).toEqual({
    ...(v.response.body as object),
    requestId: got.headers.get("x-request-id"),
  });
}

describe("me.profile-photo.get", () => {
  it("gives the stored photo with the address of its bytes", async () => {
    const base = await start();
    const v = vector(GET, "photo");
    const got = await fetch(base, { headers: v.request.headers ?? {} });
    expect(got.status).toBe(200);
    expect(got.headers.get("cache-control")).toBe("no-store");
    expect(await got.json()).toEqual(v.response.body);
  });

  it("gives null without a photo, so WEB keeps the initials", async () => {
    read = async () => ({ status: "ok", photo: null });
    const base = await start();
    const v = vector(GET, "no-photo");
    const got = await fetch(base, { headers: v.request.headers ?? {} });
    expect(await got.json()).toEqual({ photo: null });
  });

  it("answers 401 without a cookie or a live session and 422 for a query, which never names a person", async () => {
    const base = await start();
    await expectProblem(await fetch(base), vector(GET, "unauthorized"));
    const q = vector(GET, "query");
    await expectProblem(
      await fetch(`${base}?user=${q.request.query!.user}`, { headers: q.request.headers ?? {} }),
      q,
    );
    expect(calls).toEqual([]);
    read = async () => ({ status: "unauthorized" });
    const s = vector(GET, "photo");
    expect((await fetch(base, { headers: s.request.headers ?? {} })).status).toBe(401);
  });

  it("answers 503 when the store throws or answers outside the contract", async () => {
    read = async () => {
      throw new Error("down");
    };
    const base = await start();
    const v = vector(GET, "unavailable");
    await expectProblem(await fetch(base, { headers: v.request.headers ?? {} }), v);
    read = async () => ({ status: "ok", photo: { ...STORED, width: 5000 } });
    expect((await fetch(base, { headers: v.request.headers ?? {} })).status).toBe(503);
  });
});

describe("me.profile-photo-image.get", () => {
  it("serves the bytes with their type, nosniff, the ETag and an immutable cache", async () => {
    const base = await start();
    const v = vector(IMAGE, "png");
    const got = await fetch(`${base}/${v.request.params!.hash}`, {
      headers: v.request.headers ?? {},
    });
    expect(got.status).toBe(200);
    for (const [name, value] of Object.entries(v.response.headers!)) {
      expect(got.headers.get(name)).toBe(value);
    }
    expect(got.headers.get("content-type")).toBe("image/png");
    // The security layer's policy: nothing in the bytes may run, load or be framed.
    expect(got.headers.get("content-security-policy")).toMatch(/^default-src 'none'/u);
    expect(Buffer.from(await got.arrayBuffer()).equals(PNG)).toBe(true);
    expect(calls).toEqual([["bytes", expect.any(String), v.request.params!.hash]]);
  });

  it("answers 404 for another or an old hash; a malformed one reaches the store as no hash", async () => {
    bytes = async () => ({ status: "not_found" });
    const base = await start();
    const old = vector(IMAGE, "old-hash");
    await expectProblem(
      await fetch(`${base}/${old.request.params!.hash}`, { headers: old.request.headers ?? {} }),
      old,
    );
    const bad = vector(IMAGE, "malformed-hash");
    await expectProblem(
      await fetch(`${base}/${bad.request.params!.hash}`, { headers: bad.request.headers ?? {} }),
      bad,
    );
    expect(calls.at(-1)).toEqual(["bytes", expect.any(String), ""]);
  });

  it("answers 401 without a cookie and 503 when the store throws", async () => {
    const base = await start();
    const v = vector(IMAGE, "unauthorized");
    await expectProblem(await fetch(`${base}/${v.request.params!.hash}`), v);
    expect(calls).toEqual([]);
    bytes = async () => {
      throw new Error("down");
    };
    const u = vector(IMAGE, "unavailable");
    await expectProblem(
      await fetch(`${base}/${u.request.params!.hash}`, { headers: u.request.headers ?? {} }),
      u,
    );
  });
});

describe("me.profile-photo.put", () => {
  it("keeps the PNG with the type and size read from its bytes and answers the stored photo", async () => {
    const base = await start();
    const v = vector(PUT, "png");
    const got = await send(base, "PUT", v);
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual(v.response.body);
    expect(calls).toEqual([
      ["put", expect.any(String), { mediaType: "image/png", bytes: PNG, width: 1, height: 1 }],
    ]);
  });

  it("drops the location and other metadata of a JPEG before it reaches the store", async () => {
    const base = await start();
    const jpeg = jpegWithExif(640, 480);
    expect(jpeg.includes(Buffer.from("GPS"))).toBe(true);
    const got = await send(base, "PUT", vector(PUT, "png"), {
      imageBase64: jpeg.toString("base64"),
    });
    expect(got.status).toBe(200);
    const write = calls[0]![2] as ProfilePhotoPut;
    expect(write).toMatchObject({ mediaType: "image/jpeg", width: 640, height: 480 });
    expect(write.bytes.includes(Buffer.from("GPS"))).toBe(false);
    expect(write.bytes.includes(Buffer.from("Exif"))).toBe(false);
    expect(write.bytes.length).toBeLessThan(jpeg.length);
  });

  it("drops the text of a PNG", () => {
    const reading = readPhoto(png(2, 3, "Author\0Izmisljena Osoba").toString("base64"));
    expect(reading.status).toBe("ok");
    if (reading.status !== "ok") return;
    expect(reading.photo).toMatchObject({ mediaType: "image/png", width: 2, height: 3 });
    expect(reading.photo.bytes.includes(Buffer.from("Izmisljena"))).toBe(false);
  });

  it.each([
    ["svg-refused"],
    ["not-an-image"],
    ["unknown-key"],
    ["not-base64"],
    ["invalid-json"],
    ["unsupported-media-type"],
    ["origin-missing"],
    ["origin-mismatch"],
    ["cross-site"],
  ])("refuses %s as its vector says and never calls the store", async (name) => {
    const base = await start();
    const v = vector(PUT, name);
    await expectProblem(await send(base, "PUT", v), v);
    expect(calls).toEqual([]);
  });

  it.each([
    ["a PNG wider than 4096 pixels", png(4097, 1)],
    ["a PNG taller than 4096 pixels", png(1, 4097)],
    ["a JPEG wider than 4096 pixels", jpegWithExif(4097, 10)],
    ["a GIF", Buffer.from("474946383961010001000000002c000000000100010000020144003b", "hex")],
    ["a PNG cut short", png(2, 2).subarray(0, 40)],
    [
      "bytes with a PNG signature only",
      Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(64)]),
    ],
  ])("refuses %s as 422 before the store", async (_what, image) => {
    const base = await start();
    const got = await send(base, "PUT", vector(PUT, "png"), {
      imageBase64: image.toString("base64"),
    });
    expect(got.status).toBe(422);
    expect(calls).toEqual([]);
  });

  it("takes 4096 pixels a side", () => {
    expect(readPhoto(png(4096, 1).toString("base64")).status).toBe("ok");
    expect(readPhoto(png(1, 4096).toString("base64")).status).toBe("ok");
  });

  it("refuses Base64 that is not canonical", () => {
    const b64 = PNG.toString("base64");
    expect(readPhoto(b64).status).toBe("ok");
    expect(readPhoto(b64.replace(/=+$/u, "")).status).toBe("invalid_input");
  });

  it("answers 413 for more than 2 MiB of image, before the store", async () => {
    const big = Buffer.concat([png(1, 1), Buffer.alloc(2 * 1024 * 1024)]);
    expect(readPhoto(big.toString("base64")).status).toBe("body_too_large");
    const base = await start();
    const got = await send(base, "PUT", vector(PUT, "png"), {
      imageBase64: big.subarray(0, 2 * 1024 * 1024 + 1).toString("base64"),
    });
    expect(got.status).toBe(413);
    expect(calls).toEqual([]);
  });

  it("answers 401 without a cookie or a live session, 422 when the database refuses and 503 when it throws", async () => {
    const base = await start();
    const v = vector(PUT, "unauthorized");
    await expectProblem(await send(base, "PUT", v), v);
    expect(calls).toEqual([]);
    put = async () => ({ status: "unauthorized" });
    expect((await send(base, "PUT", vector(PUT, "png"))).status).toBe(401);
    put = async () => ({ status: "invalid_input" });
    expect((await send(base, "PUT", vector(PUT, "png"))).status).toBe(422);
    put = async () => {
      throw new Error("down");
    };
    const u = vector(PUT, "unavailable");
    await expectProblem(await send(base, "PUT", u), u);
  });
});

describe("me.profile-photo.delete", () => {
  it("removes the photo and answers 204 with no body", async () => {
    const base = await start();
    const v = vector(DELETE, "removed");
    const got = await send(base, "DELETE", v);
    expect(got.status).toBe(204);
    expect(got.headers.get("cache-control")).toBe("no-store");
    expect(await got.text()).toBe("");
    expect(calls).toEqual([["remove", expect.any(String)]]);
  });

  it.each([["origin-missing"], ["origin-mismatch"], ["cross-site"], ["unauthorized"]])(
    "refuses %s as its vector says and never calls the store",
    async (name) => {
      const base = await start();
      const v = vector(DELETE, name);
      await expectProblem(await send(base, "DELETE", v), v);
      expect(calls).toEqual([]);
    },
  );

  it("answers 401 for an ended session and 503 when the store throws", async () => {
    remove = async () => ({ status: "unauthorized" });
    const base = await start();
    expect((await send(base, "DELETE", vector(DELETE, "removed"))).status).toBe(401);
    remove = async () => {
      throw new Error("down");
    };
    const u = vector(DELETE, "unavailable");
    await expectProblem(await send(base, "DELETE", u), u);
  });
});
