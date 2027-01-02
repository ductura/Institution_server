import { describe, expect, it } from "vitest";

import {
  cameraTiff,
  CLEAN_JPEG,
  CLEAN_PNG,
  JPEG_ORIENTATION_6_STORED,
  JPEG_ORIENTATION_6_WITH_GPS,
  JPEG_WITH_GPS,
  jpegWithExif,
  PNG_WITH_TEXT,
} from "./metadata.fixture.ts";
import { withoutMetadata } from "./metadata.ts";
import { type DroppedPart, pictureOrigin } from "./origin.ts";

function originOf(file: Buffer, mediaType: "image/png" | "image/jpeg" = "image/jpeg") {
  const dropped: DroppedPart[] = [];
  const stored = withoutMetadata(file, mediaType, dropped);
  if (stored === undefined) throw new Error("broken fixture");
  return pictureOrigin(dropped, !stored.equals(file));
}

describe("pictureOrigin", () => {
  it("says nothing was taken out of a file stored as received", () => {
    const nothing = { takenAt: null, removed: [] };
    expect(originOf(CLEAN_JPEG)).toEqual(nothing);
    expect(originOf(CLEAN_PNG, "image/png")).toEqual(nothing);
    // A file already stored once comes back unchanged, its orientation included.
    expect(originOf(JPEG_ORIENTATION_6_STORED)).toEqual(nothing);
  });

  it("reads the clock of the camera and names the kinds of data", () => {
    expect(originOf(jpegWithExif(cameraTiff("2026:11:14 16:32:05")))).toEqual({
      takenAt: "2026-11-14T16:32:05",
      removed: ["device", "time"],
    });
  });

  it.each([
    ["an impossible day", "2026:02:31 10:00:00"],
    ["an empty date", "0000:00:00 00:00:00"],
    ["an impossible hour", "2026:11:14 25:00:00"],
    ["another form", "2026-11-14 16:32:05"],
  ])("falls back to the time of digitizing, then to nothing: %s", (_label, broken) => {
    expect(originOf(jpegWithExif(cameraTiff(broken, "2026:11:15 08:00:00"))).takenAt).toBe(
      "2026-11-15T08:00:00",
    );
    expect(originOf(jpegWithExif(cameraTiff(broken))).takenAt).toBeNull();
  });

  it("names the location, never its value", () => {
    expect(originOf(JPEG_WITH_GPS)).toEqual({ takenAt: null, removed: ["location", "other"] });
    expect(originOf(JPEG_ORIENTATION_6_WITH_GPS).removed).toEqual(["location", "device", "other"]);
    expect(originOf(PNG_WITH_TEXT, "image/png")).toEqual({
      takenAt: null,
      removed: ["location", "time", "other"],
    });
  });

  it("names data after the end of the picture", () => {
    expect(originOf(Buffer.concat([CLEAN_JPEG, CLEAN_JPEG]))).toEqual({
      takenAt: null,
      removed: ["other"],
    });
  });

  it("never throws on a broken block, whatever it is cut to or points at", () => {
    const tiff = cameraTiff("2026:11:14 16:32:05");
    for (let length = 0; length <= tiff.length; length++) {
      expect(originOf(jpegWithExif(tiff.subarray(0, length))).removed).not.toEqual([]);
    }
    for (let at = 0; at < tiff.length; at++) {
      const broken = Buffer.from(tiff);
      broken[at] = 0xff;
      expect(originOf(jpegWithExif(broken)).removed).not.toEqual([]);
    }
  });
});
