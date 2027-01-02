// TEH-88: what the file a person picked said about itself, read before that is
// taken out of it (metadata.ts). Only the author of the picture ever gets this:
// when it was taken and which kinds of data are no longer in the stored file,
// never the location or the name of the device.

/** A part left out of the stored file: a JPEG marker or a PNG chunk, and its content. */
export type DroppedPart = { kind: string; payload: Buffer };

/** The kinds of data a stored picture no longer has, in this order. */
export const REMOVED_KINDS = ["location", "device", "time", "other"] as const;
export type RemovedKind = (typeof REMOVED_KINDS)[number];

export type PictureOrigin = {
  /** The clock of the camera, without a zone: YYYY-MM-DDTHH:MM:SS. Null when the file does not say. */
  takenAt: string | null;
  removed: RemovedKind[];
};

const EXIF = "Exif\0\0";
const ASCII = 2;
const EXIF_IFD = 0x8769;
const GPS_IFD = 0x8825;
const DATE_TIME_ORIGINAL = 0x9003;
const DATE_TIME_DIGITIZED = 0x9004;
/** DateTime and its two Exif forms, their offsets from UTC and their fractions. */
const TIME_TAGS = new Set([
  ...[0x0132, DATE_TIME_ORIGINAL, DATE_TIME_DIGITIZED],
  ...[0x9010, 0x9011, 0x9012, 0x9290, 0x9291, 0x9292],
]);
/** Make, Model, Software, MakerNote, owner, serial number and lens. */
const DEVICE_TAGS = new Set([
  ...[0x010f, 0x0110, 0x0131, 0x927c],
  ...[0xa430, 0xa431, 0xa432, 0xa433, 0xa434, 0xa435],
]);

type Entry = { type: number; count: number; at: number };

/** Reads a TIFF block; an offset outside it is a missing value, never an error. */
function tiffReader(tiff: Buffer) {
  const order = tiff.toString("latin1", 0, 2);
  if (tiff.length < 8 || (order !== "II" && order !== "MM")) return undefined;
  const little = order === "II";
  const read16 = (at: number) => (little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
  const read32 = (at: number) => (little ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at));
  if (read16(2) !== 42) return undefined;
  return {
    first: read32(4),
    offset: (entry: Entry) => read32(entry.at),
    entries(ifd: number): Map<number, Entry> {
      const found = new Map<number, Entry>();
      if (ifd < 8 || ifd + 2 > tiff.length) return found;
      const end = ifd + 2 + read16(ifd) * 12;
      if (end > tiff.length) return found;
      for (let at = ifd + 2; at < end; at += 12) {
        found.set(read16(at), { type: read16(at + 2), count: read32(at + 4), at: at + 8 });
      }
      return found;
    },
    text(entry: Entry | undefined): string | undefined {
      if (entry?.type !== ASCII) return undefined;
      const start = entry.count > 4 ? read32(entry.at) : entry.at;
      if (start + entry.count > tiff.length) return undefined;
      return tiff.toString("latin1", start, start + entry.count);
    },
  };
}

/** An Exif date as an ISO local date and time, or null when it is not a real one. */
function localTime(text: string | undefined): string | null {
  const parts = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})\0?$/.exec(text ?? "");
  if (parts === null) return null;
  const [, year, month, day, hour, minute, second] = parts;
  const iso = `${year}-${month}-${day}T${hour}:${minute}:${second}`;
  const time = new Date(`${iso}.000Z`);
  if (Number(year) < 1900 || Number.isNaN(time.getTime())) return null;
  // A day such as 31 February is moved by Date, so the text must come back the same.
  return time.toISOString().slice(0, 19) === iso ? iso : null;
}

function ofTiff(block: Buffer): PictureOrigin {
  const removed = new Set<RemovedKind>();
  const tiff = tiffReader(block);
  if (tiff === undefined) return { takenAt: null, removed: [] };
  const main = tiff.entries(tiff.first);
  const pointer = main.get(EXIF_IFD);
  const exif = pointer ? tiff.entries(tiff.offset(pointer)) : new Map<number, Entry>();
  if (main.has(GPS_IFD)) removed.add("location");
  for (const tag of [...main.keys(), ...exif.keys()]) {
    if (TIME_TAGS.has(tag)) removed.add("time");
    if (DEVICE_TAGS.has(tag)) removed.add("device");
  }
  return {
    takenAt:
      localTime(tiff.text(exif.get(DATE_TIME_ORIGINAL))) ??
      localTime(tiff.text(exif.get(DATE_TIME_DIGITIZED))),
    removed: [...removed],
  };
}

/** XMP and the texts of a PNG: only their kind is read, never a value. */
function ofText(text: string): RemovedKind[] {
  const removed: RemovedKind[] = [];
  if (/GPS/.test(text)) removed.push("location");
  if (/(?:tiff:(?:Make|Model)|CreatorTool|aux:|^Software\0)/.test(text)) removed.push("device");
  if (/(?:CreateDate|ModifyDate|MetadataDate|DateTime|DateCreated|^Creation Time\0)/.test(text))
    removed.push("time");
  return removed;
}

function ofPart({ kind, payload }: DroppedPart): PictureOrigin {
  if (kind === "eXIf") return ofTiff(payload);
  if (kind === "APP1" && payload.toString("latin1", 0, EXIF.length) === EXIF)
    return ofTiff(payload.subarray(EXIF.length));
  if (kind === "tIME") return { takenAt: null, removed: ["time"] };
  if (kind === "APP1" || kind === "tEXt" || kind === "zTXt" || kind === "iTXt")
    return { takenAt: null, removed: ofText(payload.toString("latin1")) };
  return { takenAt: null, removed: [] };
}

/**
 * What the parts left out said. `changed` is whether the stored bytes differ from
 * those received: then at least one kind is named, and otherwise none is.
 */
export function pictureOrigin(dropped: readonly DroppedPart[], changed: boolean): PictureOrigin {
  if (!changed) return { takenAt: null, removed: [] };
  const removed = new Set<RemovedKind>();
  let takenAt: string | null = null;
  for (const part of dropped) {
    const origin = ofPart(part);
    takenAt ??= origin.takenAt;
    for (const kind of origin.removed) removed.add(kind);
    if (origin.removed.length === 0) removed.add("other");
  }
  if (removed.size === 0) removed.add("other");
  return { takenAt, removed: REMOVED_KINDS.filter((kind) => removed.has(kind)) };
}
