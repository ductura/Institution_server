// The package of a received ODT, shared by the v2 and the v5 reader: the same checks in the same
// order as they always were (read-odt.ts), the first failure is the answer. styles.xml is only
// read when it is asked for, under the same rule on active content; meta.xml and settings.xml never.
import { decodeStrictUtf8 } from "../../domain/index.ts";
import type { ImportReadLimitsV1, ImportReadRejectCode } from "../../contracts/index.ts";

import {
  elementsOf,
  openZip,
  readXml,
  XML_MAX_ELEMENTS,
  walk,
  type XmlElement,
  type ZipArchive,
} from "../docx/index.ts";

import { OFFICE_NS } from "./convert.ts";
import { hasOdtSignature, ODT_MIMETYPE } from "./signature.ts";

const MANIFEST_NS = "urn:oasis:names:tc:opendocument:xmlns:manifest:1.0";
const SCRIPT_NS = "urn:oasis:names:tc:opendocument:xmlns:script:1.0";
const DRAW_NS = "urn:oasis:names:tc:opendocument:xmlns:drawing:1.0";
const EMBEDDED_ELEMENTS: ReadonlySet<string> = new Set([
  "object",
  "object-ole",
  "plugin",
  "applet",
]);

export type Refused = { readonly ok: false; readonly code: ImportReadRejectCode };
export const refuse = (code: ImportReadRejectCode): Refused => ({ ok: false, code });

/** A part only macros or embedded objects use, by its (lowercase) name. */
function activePart(archive: ZipArchive): ImportReadRejectCode | null {
  for (const key of archive.entries.keys()) {
    if (/^(?:basic|scripts)\//u.test(key)) return "MACRO_PRESENT";
    if (/^object[ _]?[0-9]+\//u.test(key)) return "EMBEDDED_CONTENT";
  }
  return null;
}

function activeContent(content: XmlElement): ImportReadRejectCode | null {
  for (const element of walk(content)) {
    if (element.ns === SCRIPT_NS) return "MACRO_PRESENT";
    if (
      element.ns === OFFICE_NS &&
      (element.local === "scripts" || element.local === "event-listeners") &&
      elementsOf(element).length > 0
    )
      return "MACRO_PRESENT";
    if (element.ns === DRAW_NS && EMBEDDED_ELEMENTS.has(element.local)) return "EMBEDDED_CONTENT";
  }
  return null;
}

export type OdtPackage =
  | {
      readonly ok: true;
      readonly content: XmlElement;
      /** styles.xml; null when it was not asked for or the package has none. */
      readonly styles: XmlElement | null;
    }
  | Refused;

export function openOdt(
  bytes: Uint8Array,
  limits: ImportReadLimitsV1,
  withStyles = false,
): OdtPackage {
  if (bytes.length === 0) return refuse("FILE_EMPTY");
  if (bytes.length > limits.maxInputBytes) return refuse("FILE_TOO_LARGE");
  if (!hasOdtSignature(bytes)) return refuse("FORMAT_NOT_ALLOWED");
  const zip = openZip(bytes, limits);
  if (!zip.ok) return zip;
  const { archive } = zip;
  const mimetype = archive.read("mimetype");
  if (!mimetype.ok) return mimetype;
  // The entry the signature saw, now inflated and CRC-checked: exactly the type, nothing around it.
  if (decodeStrictUtf8(mimetype.bytes) !== ODT_MIMETYPE) return refuse("FORMAT_NOT_ALLOWED");
  const active = activePart(archive);
  if (active !== null) return refuse(active);

  const xmlLimits = {
    maxDepth: limits.maxXmlDepth,
    maxAttributes: limits.maxXmlAttributes,
    budget: { elements: XML_MAX_ELEMENTS },
  };
  const xmlOf = (name: string): { ok: true; root: XmlElement } | Refused => {
    const part = archive.read(name);
    if (!part.ok) return part;
    return readXml(part.bytes, xmlLimits);
  };
  const manifest = xmlOf("META-INF/manifest.xml");
  if (!manifest.ok) return manifest;
  if (manifest.root.ns !== MANIFEST_NS || manifest.root.local !== "manifest")
    return refuse("PACKAGE_INVALID");
  for (const element of walk(manifest.root)) {
    if (element.ns === MANIFEST_NS && element.local === "encryption-data")
      return refuse("ZIP_ENCRYPTED");
  }
  const contentXml = xmlOf("content.xml");
  if (!contentXml.ok) return contentXml;
  const activeCode = activeContent(contentXml.root);
  if (activeCode !== null) return refuse(activeCode);
  if (!withStyles || !archive.entries.has("styles.xml"))
    return { ok: true, content: contentXml.root, styles: null };
  const stylesXml = xmlOf("styles.xml");
  if (!stylesXml.ok) return stylesXml;
  const activeStyles = activeContent(stylesXml.root);
  if (activeStyles !== null) return refuse(activeStyles);
  return { ok: true, content: contentXml.root, styles: stylesXml.root };
}
