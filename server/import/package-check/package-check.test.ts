// TEH-151: a stored package is the kind its name says and stays within every limit. All invented.
import { expect, it } from "vitest";

import { IMPORT_READ_LIMITS } from "../../contracts/index.ts";
import { readXml } from "../docx/index.ts";
import { checkStoredPackage, isTooLarge, type PackageKind } from "./index.ts";

type Entry = { name: string; data?: string; unpacked?: number };

/** A ZIP of stored entries; `unpacked` is what the directory declares instead of the real size. */
function zip(entries: readonly Entry[], count = entries.length): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const { name, data = "", unpacked = Buffer.byteLength(data) } of entries) {
    const nameBytes = Buffer.from(name, "latin1");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt32LE(unpacked, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt32LE(unpacked, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    const whole = Buffer.concat([local, nameBytes, Buffer.from(data)]);
    locals.push(whole);
    centrals.push(central, nameBytes);
    offset += whole.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const office = (folder: string) =>
  zip([{ name: "[Content_Types].xml" }, { name: `${folder}/part.xml` }]);
const ODS = "application/vnd.oasis.opendocument.spreadsheet";
const PACKAGES: Record<PackageKind, Buffer> = {
  docx: office("word"),
  xlsx: office("xl"),
  pptx: office("ppt"),
  ods: zip([{ name: "mimetype", data: ODS }, { name: "content.xml" }]),
  zip: zip([{ name: "mjerenja.csv", data: "a,b" }]),
};
const OFFICE = ["docx", "xlsx", "pptx", "ods"] as const;

it("accepts each package under its own kind and refuses it under another", () => {
  for (const kind of OFFICE) {
    expect(checkStoredPackage(PACKAGES[kind], kind)).toBe("ok");
    expect(checkStoredPackage(PACKAGES[kind], "zip")).toBe("ok");
    for (const other of OFFICE)
      if (other !== kind) expect(checkStoredPackage(PACKAGES[kind], other)).toBe("not_this_kind");
  }
});

it("keeps a ZIP whose file names are in an old code page", () => {
  expect(checkStoredPackage(zip([{ name: "mjera\xe7.csv" }]), "zip")).toBe("ok");
});

it("refuses a bare ZIP signature, a cut file, hidden entries and another ODF type", () => {
  const bare = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(100)]);
  expect(checkStoredPackage(bare, "zip")).toBe("not_this_kind");
  expect(checkStoredPackage(bare.subarray(0, 4), "zip")).toBe("not_this_kind");
  expect(checkStoredPackage(PACKAGES.xlsx.subarray(0, -1), "xlsx")).toBe("not_this_kind");
  expect(checkStoredPackage(zip([{ name: "a" }, { name: "b" }], 1), "zip")).toBe("not_this_kind");
  const template = zip([{ name: "mimetype", data: `${ODS}-template` }]);
  expect(checkStoredPackage(template, "ods")).toBe("not_this_kind");
});

it("refuses a package just above each limit and keeps one exactly at it", () => {
  const two = zip([
    { name: "a", unpacked: 600 },
    { name: "b", unpacked: 400 },
  ]);
  const limits = { maxEntries: 2, maxTotalBytes: 1000, maxRatio: 10 };
  expect(checkStoredPackage(two, "zip", limits)).toBe("ok");
  expect(checkStoredPackage(two, "zip", { ...limits, maxEntries: 1 })).toBe("too_large");
  expect(checkStoredPackage(two, "zip", { ...limits, maxTotalBytes: 999 })).toBe("too_large");
  expect(checkStoredPackage(two, "zip", { ...limits, maxRatio: 1000 / two.length })).toBe("ok");
  expect(checkStoredPackage(two, "zip", { ...limits, maxRatio: 999 / two.length })).toBe(
    "too_large",
  );
  expect(checkStoredPackage(zip([{ name: "a", unpacked: 0xffffffff }]), "zip")).toBe("too_large");
});

it("answers any damaged package without throwing", () => {
  let seed = 53;
  const next = (below: number) => (seed = (seed * 48271) % 0x7fffffff) % below;
  for (let round = 0; round < 3000; round += 1) {
    const bytes = Buffer.from(PACKAGES[OFFICE[next(4)]!]);
    for (let flips = 1 + next(6); flips > 0; flips -= 1) bytes[next(bytes.length)] = next(256);
    const cut = next(3) === 0 ? bytes.subarray(0, next(bytes.length)) : bytes;
    for (const kind of OFFICE)
      expect(["ok", "not_this_kind", "too_large"]).toContain(checkStoredPackage(cut, kind));
  }
});

it("stops XML with more elements than the budget, shared by every part of one file", () => {
  const budget = { elements: 5 };
  const limits = { maxDepth: IMPORT_READ_LIMITS.maxXmlDepth, maxAttributes: 10, budget };
  const three = Buffer.from("<a><b/><b/></a>");
  expect(readXml(three, limits)).toMatchObject({ ok: true });
  expect(readXml(three, limits)).toEqual({ ok: false, code: "CONTENT_TOO_LARGE" });
});

it("tells a refusal for size from one for content", () => {
  for (const code of ["ZIP_TOTAL_TOO_LARGE", "CONTENT_TOO_LARGE", "PDF_TOO_MANY_PAGES"])
    expect(isTooLarge(code)).toBe(true);
  for (const code of ["ZIP_INVALID", "MACRO_PRESENT", "XML_TOO_DEEP"])
    expect(isTooLarge(code)).toBe(false);
});
