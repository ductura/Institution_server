// PROC-META-SRV cinjenice-metapodataka-uvoza (Ustav v1.13 C-14 t. 1, C-45, N-1; contract
// server/contracts/import/file-facts.ts): the technical facts a DOCX or ODT states about
// itself. Called only for a file the import reader has already accepted, with the same read
// limits and the same ZIP and XML readers (no DTD, no entity, no zip bomb).
//
// What is taken, and nothing else:
//   DOCX  docProps/core.xml   dcterms:created, dcterms:modified, cp:revision
//         docProps/app.xml    TotalTime, Revision (when core has none), Application, AppVersion
//         main document       how many w:ins, w:del, w:moveFrom, w:moveTo; how many distinct
//                             values the w:rsid* attributes carry (the values are dropped)
//   ODT   meta.xml            meta:creation-date, dc:date, meta:editing-duration,
//                             meta:editing-cycles, meta:generator
//         content.xml         how many text:changed-region
// Never dc:creator, cp:lastModifiedBy, w:author, meta:initial-creator, an e-mail, a title or
// the file name: those elements and attributes are not looked at. The program name becomes
// one of a closed list or "other", so free text from the file never leaves this function.
// A fact the file does not state, or states in a form outside the contract, is null.
import {
  IMPORT_FILE_FACT_APPLICATIONS,
  isImportFileFactsV1,
  MAX_IMPORT_FILE_FACT_COUNT,
  MAX_IMPORT_FILE_FACT_MINUTES,
  type ImportFileFactApplication,
  type ImportFileFactsV1,
  type ImportReadLimitsV1,
} from "../../contracts/index.ts";

import {
  attributeOf,
  elementsOf,
  openZip,
  readXml,
  type XmlElement,
  type ZipArchive,
} from "../docx/index.ts";

const RELATIONSHIPS_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const CORE_NS = "http://schemas.openxmlformats.org/package/2006/metadata/core-properties";
const EXTENDED_NS = "http://schemas.openxmlformats.org/officeDocument/2006/extended-properties";
const DCTERMS_NS = "http://purl.org/dc/terms/";
const DC_NS = "http://purl.org/dc/elements/1.1/";
const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const OFFICE_NS = "urn:oasis:names:tc:opendocument:xmlns:office:1.0";
const META_NS = "urn:oasis:names:tc:opendocument:xmlns:meta:1.0";
const TEXT_NS = "urn:oasis:names:tc:opendocument:xmlns:text:1.0";

/** The longest text of one fact element looked at; longer is not a fact of this contract. */
const MAX_FACT_TEXT = 256;
const TRACKED_DOCX: ReadonlySet<string> = new Set(["ins", "del", "moveFrom", "moveTo"]);

export const NO_FILE_FACTS: ImportFileFactsV1 = Object.freeze({
  createdAt: null,
  modifiedAt: null,
  editingMinutes: null,
  revisionCount: null,
  application: null,
  applicationVersion: null,
  trackedChangeCount: null,
  rsidCount: null,
});

/** Every element under `root`, root included; depth is bounded by the XML reader. */
function* walk(root: XmlElement): Generator<XmlElement> {
  const stack: XmlElement[] = [root];
  for (let element = stack.pop(); element !== undefined; element = stack.pop()) {
    yield element;
    stack.push(...elementsOf(element));
  }
}

/** The text of an element's own text children, trimmed; null when empty or too long. */
function textOf(element: XmlElement | undefined): string | null {
  if (element === undefined) return null;
  let text = "";
  for (const child of element.children) {
    if (typeof child !== "string") continue;
    text += child;
    if (text.length > MAX_FACT_TEXT) return null;
  }
  const trimmed = text.trim();
  return trimmed === "" ? null : trimmed;
}

const childOf = (parent: XmlElement | null, ns: string, local: string) =>
  parent === null ? undefined : elementsOf(parent).find((e) => e.ns === ns && e.local === local);

const STATED_TIME =
  /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2})(?::([0-9]{2})(?:\.[0-9]{1,9})?)?(Z|[+-][0-9]{2}:[0-9]{2})?$/u;

/** A stated time to the minute: UTC with "Z" when the file gave a zone, else as written. */
export function statedTimeOf(text: string | null): string | null {
  const match = text === null ? null : STATED_TIME.exec(text);
  if (match === null) return null;
  const [, y, mo, d, h, mi, s, zone] = match;
  const year = Number(y);
  if (year < 1900 || year > 2999 || Number(h) > 23 || Number(mi) > 59 || Number(s ?? 0) > 59)
    return null;
  const base = Date.UTC(year, Number(mo) - 1, Number(d), Number(h), Number(mi));
  const day = new Date(base);
  if (day.getUTCMonth() !== Number(mo) - 1 || day.getUTCDate() !== Number(d)) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (zone === undefined) return `${y}-${mo}-${d}T${h}:${mi}`;
  const offset =
    zone === "Z"
      ? 0
      : (zone.startsWith("-") ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4)));
  if (zone !== "Z" && (Number(zone.slice(1, 3)) > 14 || Number(zone.slice(4)) > 59)) return null;
  const utc = new Date(base - offset * 60_000);
  const utcYear = utc.getUTCFullYear();
  if (utcYear < 1900 || utcYear > 2999) return null;
  return `${utcYear}-${pad(utc.getUTCMonth() + 1)}-${pad(utc.getUTCDate())}T${pad(utc.getUTCHours())}:${pad(utc.getUTCMinutes())}Z`;
}

/** A whole number written as plain digits within `max`, else null. */
export function countOf(text: string | null, max = MAX_IMPORT_FILE_FACT_COUNT): number | null {
  if (text === null || !/^[0-9]{1,10}$/u.test(text)) return null;
  const value = Number(text);
  return value <= max ? value : null;
}

const DURATION =
  /^P(?:([0-9]{1,9})D)?(?:T(?:([0-9]{1,9})H)?(?:([0-9]{1,9})M)?(?:([0-9]{1,9})(?:\.[0-9]{1,9})?S)?)?$/u;

/** An ODT editing duration (PnDTnHnMnS) as whole minutes, else null. */
export function minutesOfDuration(text: string | null): number | null {
  const match = text === null || text === "P" || text.endsWith("T") ? null : DURATION.exec(text);
  if (match === null) return null;
  const [, d, h, m, s] = match.map((part) => Number(part ?? 0));
  const minutes = Math.floor(d! * 1440 + h! * 60 + m! + s! / 60);
  return Number.isSafeInteger(minutes) && minutes <= MAX_IMPORT_FILE_FACT_MINUTES ? minutes : null;
}

/** The program as one name of the closed list, "other", or null when none is stated. */
export function applicationOf(text: string | null): ImportFileFactApplication | null {
  if (text === null) return null;
  const lower = text.toLowerCase();
  const named: ImportFileFactApplication =
    lower.includes("microsoft") && lower.includes("word")
      ? "Microsoft Word"
      : lower.includes("libreoffice")
        ? "LibreOffice"
        : lower.includes("openoffice")
          ? "Apache OpenOffice"
          : lower.includes("onlyoffice")
            ? "ONLYOFFICE"
            : /^wps\b/u.test(lower)
              ? "WPS Office"
              : /^(?:apple )?pages\b/u.test(lower)
                ? "Apple Pages"
                : lower.startsWith("google")
                  ? "Google Docs"
                  : "other";
  return IMPORT_FILE_FACT_APPLICATIONS.includes(named) ? named : "other";
}

const VERSION = /^[0-9]{1,6}(?:\.[0-9]{1,6}){0,3}$/u;

/** A program version of digits and dots, or the leading one after "name/", else null. */
export function versionOf(text: string | null): string | null {
  if (text === null) return null;
  if (VERSION.test(text)) return text;
  const after = /^[^/]{1,64}\/([0-9]{1,6}(?:\.[0-9]{1,6}){0,3})(?![0-9])/u.exec(text);
  return after === null ? null : after[1]!;
}

function partXml(archive: ZipArchive, name: string, limits: ImportReadLimitsV1): XmlElement | null {
  const key = name.toLowerCase();
  if (!archive.entries.has(key)) return null;
  const part = archive.read(key);
  if (!part.ok) return null;
  const xml = readXml(part.bytes, {
    maxDepth: limits.maxXmlDepth,
    maxAttributes: limits.maxXmlAttributes,
  });
  return xml.ok ? xml.root : null;
}

/** The targets of the package's own relationships, by the last segment of their type. */
function rootTargets(archive: ZipArchive, limits: ImportReadLimitsV1): Map<string, string> {
  const targets = new Map<string, string>();
  const root = partXml(archive, "_rels/.rels", limits);
  if (root === null || root.ns !== RELATIONSHIPS_NS) return targets;
  for (const item of elementsOf(root)) {
    const type = attributeOf(item, "", "Type");
    const target = attributeOf(item, "", "Target");
    if (
      type === undefined ||
      target === undefined ||
      attributeOf(item, "", "TargetMode") === "External"
    )
      continue;
    const path = target.startsWith("/") ? target.slice(1) : target;
    const kind = type.split("/").at(-1) ?? "";
    if (path !== "" && !path.split("/").includes("..") && !targets.has(kind))
      targets.set(kind, path);
  }
  return targets;
}

function docxFacts(archive: ZipArchive, limits: ImportReadLimitsV1): ImportFileFactsV1 {
  const targets = rootTargets(archive, limits);
  const of = (kind: string) => {
    const target = targets.get(kind);
    return target === undefined ? null : partXml(archive, target, limits);
  };
  const core = of("core-properties");
  const app = of("extended-properties");
  const document = of("officeDocument");
  const coreOk = core !== null && core.ns === CORE_NS ? core : null;
  const appOk = app !== null && app.ns === EXTENDED_NS ? app : null;
  const appText = (local: string) => textOf(childOf(appOk, EXTENDED_NS, local));
  const applicationText = appText("Application");

  let trackedChangeCount: number | null = null;
  let rsidCount: number | null = null;
  if (document !== null && document.ns === W_NS) {
    let tracked = 0;
    const rsids = new Set<string>();
    for (const element of walk(document)) {
      if (element.ns === W_NS && TRACKED_DOCX.has(element.local)) tracked += 1;
      for (const attribute of element.attributes) {
        if (attribute.ns === W_NS && attribute.local.startsWith("rsid"))
          rsids.add(attribute.value.toUpperCase());
      }
    }
    trackedChangeCount = Math.min(tracked, MAX_IMPORT_FILE_FACT_COUNT);
    rsidCount = Math.min(rsids.size, MAX_IMPORT_FILE_FACT_COUNT);
    rsids.clear();
  }
  return {
    createdAt: statedTimeOf(textOf(childOf(coreOk, DCTERMS_NS, "created"))),
    modifiedAt: statedTimeOf(textOf(childOf(coreOk, DCTERMS_NS, "modified"))),
    editingMinutes: countOf(appText("TotalTime"), MAX_IMPORT_FILE_FACT_MINUTES),
    revisionCount:
      countOf(textOf(childOf(coreOk, CORE_NS, "revision"))) ?? countOf(appText("Revision")),
    application: applicationOf(applicationText),
    applicationVersion: versionOf(appText("AppVersion")) ?? versionOf(applicationText),
    trackedChangeCount,
    rsidCount,
  };
}

function odtFacts(archive: ZipArchive, limits: ImportReadLimitsV1): ImportFileFactsV1 {
  const metaRoot = partXml(archive, "meta.xml", limits);
  const meta =
    metaRoot !== null && metaRoot.ns === OFFICE_NS && metaRoot.local === "document-meta"
      ? (childOf(metaRoot, OFFICE_NS, "meta") ?? null)
      : null;
  const metaText = (ns: string, local: string) => textOf(childOf(meta, ns, local));
  const generator = metaText(META_NS, "generator");

  let trackedChangeCount: number | null = null;
  const content = partXml(archive, "content.xml", limits);
  if (content !== null && content.ns === OFFICE_NS) {
    let tracked = 0;
    for (const element of walk(content)) {
      if (element.ns === TEXT_NS && element.local === "changed-region") tracked += 1;
    }
    trackedChangeCount = Math.min(tracked, MAX_IMPORT_FILE_FACT_COUNT);
  }
  return {
    createdAt: statedTimeOf(metaText(META_NS, "creation-date")),
    modifiedAt: statedTimeOf(metaText(DC_NS, "date")),
    editingMinutes: minutesOfDuration(metaText(META_NS, "editing-duration")),
    revisionCount: countOf(metaText(META_NS, "editing-cycles")),
    application: applicationOf(generator),
    applicationVersion: versionOf(generator),
    trackedChangeCount,
    rsidCount: null,
  };
}

/**
 * The facts a DOCX or ODT states about itself, as the closed contract record. A container
 * that cannot be opened gives every fact null; never throws on the file's content.
 */
export function readFileFacts(
  bytes: Uint8Array,
  format: "docx" | "odt",
  limits: ImportReadLimitsV1,
): ImportFileFactsV1 {
  const zip = openZip(bytes, limits);
  if (!zip.ok) return { ...NO_FILE_FACTS };
  const facts = format === "docx" ? docxFacts(zip.archive, limits) : odtFacts(zip.archive, limits);
  return isImportFileFactsV1(facts) ? facts : { ...NO_FILE_FACTS };
}
