// NF-PORTFELJ: the files of the process portfolio are deterministic, bind every
// file by its SHA-256 and are checked offline. Every course, title and id
// below is invented; the record bytes stand in for a portable record ZIP.
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { canonicalizeJcs } from "../forensics/index.ts";

import {
  buildProcessPortfolioFiles,
  PROCESS_PORTFOLIO_FILES,
  PROCESS_PORTFOLIO_FORMAT,
  verifyProcessPortfolio,
  type PortfolioEntry,
  type PortfolioLabels,
} from "./process-portfolio.ts";

const LABELS: PortfolioLabels = {
  notice: {
    contents: "Sadrzaj.",
    owner: "Vlasnik.",
    notIncluded: "Nije ukljuceno.",
    signatures: "Potpisi.",
    check: "Provjera.",
  },
  // The keys are the receipt's values (snake_case), as in the catalogue.
  evidenceRecord: Object.fromEntries([
    ["continuous", "neprekinut"],
    ["with_gaps", "s prekidima"],
  ]) as PortfolioLabels["evidenceRecord"],
  europassDescription: "Rad u kolegiju {course} ({year}), predan {date}; zapis {record}.",
  supplementHeading: "Portfelj",
  supplementLine: "{year} | {course} | {title} | {date} | {record} | {sha256}",
};

const entry = (n: number, change: Partial<PortfolioEntry> = {}): PortfolioEntry => ({
  courseName: `Izmisljeni kolegij ${n}`,
  academicYear: "2026/2027",
  assignmentTitle: `Izmisljeni zadatak ${n}`,
  workKind: "text",
  submissionId: `00000000-0000-4000-8000-00000000000${n}`,
  submittedAt: "2026-11-20T10:58:00.123456Z",
  signedAt: "2026-11-20T10:59:00.654321Z",
  afterDeadline: false,
  evidenceRecord: "continuous",
  artifactSha256: String(n).repeat(64),
  receiptDigestSha256: "f".repeat(64),
  record: new TextEncoder().encode(`izmisljeni zapis ${n}`),
  ...change,
});

const asMap = (files: readonly { name: string; data: Uint8Array }[]) =>
  new Map(files.map((file) => [file.name, file.data] as const));
const text = (data: Uint8Array | undefined) => new TextDecoder().decode(data);

describe("buildProcessPortfolioFiles", () => {
  it("writes the manifest first, the records in the given order, then the readable files", () => {
    const files = buildProcessPortfolioFiles([entry(1), entry(2)], LABELS);
    expect(files.map((file) => file.name)).toEqual([
      "manifest.json",
      "radovi/01/prenosivi-zapis.zip",
      "radovi/02/prenosivi-zapis.zip",
      "europass.json",
      "dodatak-diplomi.txt",
      "procitaj-me.txt",
    ]);
    expect(text(files[1]!.data)).toBe("izmisljeni zapis 1");
  });

  it("gives the same bytes for the same selection, other bytes for another", () => {
    const one = buildProcessPortfolioFiles([entry(1), entry(2)], LABELS);
    const again = buildProcessPortfolioFiles([entry(1), entry(2)], LABELS);
    expect(again).toEqual(one);
    const other = buildProcessPortfolioFiles([entry(1)], LABELS);
    expect(other[0]!.data).not.toEqual(one[0]!.data);
  });

  it("names every other file in the manifest with its size and SHA-256", () => {
    const files = buildProcessPortfolioFiles([entry(1)], LABELS);
    const manifest = JSON.parse(text(files[0]!.data));
    expect(text(files[0]!.data)).toBe(canonicalizeJcs(manifest));
    expect(manifest.format).toBe(PROCESS_PORTFOLIO_FORMAT);
    expect(manifest.files).toEqual(
      files.slice(1).map(({ name, data }) => ({
        name,
        size: data.byteLength,
        sha256: createHash("sha256").update(data).digest("hex"),
      })),
    );
    expect(manifest.works).toEqual([
      {
        record: "radovi/01/prenosivi-zapis.zip",
        submissionId: entry(1).submissionId,
        courseName: "Izmisljeni kolegij 1",
        academicYear: "2026/2027",
        assignmentTitle: "Izmisljeni zadatak 1",
        workKind: "text",
        submittedAt: "2026-11-20T10:58:00.123456Z",
        signedAt: "2026-11-20T10:59:00.654321Z",
        afterDeadline: false,
        evidenceRecord: "continuous",
        artifactSha256: "1".repeat(64),
        receiptDigestSha256: "f".repeat(64),
      },
    ]);
  });

  it("writes one Europass project and one supplement line per work, with the catalogue's words", () => {
    const files = asMap(
      buildProcessPortfolioFiles([entry(1), entry(2, { evidenceRecord: "with_gaps" })], LABELS),
    );
    const europass = JSON.parse(text(files.get(PROCESS_PORTFOLIO_FILES.europass)));
    expect(europass.section).toBe("projects");
    expect(europass.entries[1]).toEqual({
      title: "Izmisljeni zadatak 2",
      organisation: "Izmisljeni kolegij 2",
      academicYear: "2026/2027",
      date: "2026-11-20",
      description:
        "Rad u kolegiju Izmisljeni kolegij 2 (2026/2027), predan 2026-11-20; zapis s prekidima.",
      evidence: {
        file: "radovi/02/prenosivi-zapis.zip",
        submissionId: entry(2).submissionId,
        artifactSha256: "2".repeat(64),
        receiptDigestSha256: "f".repeat(64),
      },
    });
    expect(text(files.get(PROCESS_PORTFOLIO_FILES.supplement))).toBe(
      [
        "Portfelj",
        "",
        `2026/2027 | Izmisljeni kolegij 1 | Izmisljeni zadatak 1 | 2026-11-20 | neprekinut | ${"1".repeat(64)}`,
        `2026/2027 | Izmisljeni kolegij 2 | Izmisljeni zadatak 2 | 2026-11-20 | s prekidima | ${"2".repeat(64)}`,
        "",
      ].join("\n"),
    );
    expect(text(files.get(PROCESS_PORTFOLIO_FILES.notice))).toBe(
      "Sadrzaj.\n\nVlasnik.\n\nNije ukljuceno.\n\nPotpisi.\n\nProvjera.\n",
    );
  });

  it("does not read a placeholder inside a title or course name", () => {
    const files = asMap(
      buildProcessPortfolioFiles([entry(1, { assignmentTitle: "O {date} i {sha256}" })], LABELS),
    );
    expect(text(files.get(PROCESS_PORTFOLIO_FILES.supplement))).toContain(
      "| O {date} i {sha256} |",
    );
  });

  it("refuses an empty portfolio", () => {
    expect(() => buildProcessPortfolioFiles([], LABELS)).toThrow();
  });
});

describe("verifyProcessPortfolio", () => {
  const built = () => asMap(buildProcessPortfolioFiles([entry(1), entry(2)], LABELS));

  it("accepts the files as written and names the records to check", () => {
    expect(verifyProcessPortfolio(built())).toEqual({
      ok: true,
      records: ["radovi/01/prenosivi-zapis.zip", "radovi/02/prenosivi-zapis.zip"],
    });
  });

  it("refuses a record with one byte changed", () => {
    const files = built();
    const record = Uint8Array.from(files.get("radovi/02/prenosivi-zapis.zip")!);
    record[0] = record[0]! ^ 1;
    files.set("radovi/02/prenosivi-zapis.zip", record);
    expect(verifyProcessPortfolio(files)).toEqual({ ok: false, reason: "file_mismatch" });
  });

  it("refuses a missing file, a file the manifest does not name and a missing manifest", () => {
    const missing = built();
    missing.delete(PROCESS_PORTFOLIO_FILES.europass);
    expect(verifyProcessPortfolio(missing)).toEqual({ ok: false, reason: "file_missing" });
    const extra = built();
    extra.set("radovi/03/prenosivi-zapis.zip", new Uint8Array([1]));
    expect(verifyProcessPortfolio(extra)).toEqual({ ok: false, reason: "file_unlisted" });
    const none = built();
    none.delete(PROCESS_PORTFOLIO_FILES.manifest);
    expect(verifyProcessPortfolio(none)).toEqual({ ok: false, reason: "manifest_missing" });
  });

  it("refuses a manifest that is not its own JCS of the v1 format", () => {
    const files = built();
    const manifest = JSON.parse(text(files.get(PROCESS_PORTFOLIO_FILES.manifest)));
    const encode = (value: unknown) => new TextEncoder().encode(value as string);
    for (const bytes of [
      encode(JSON.stringify(manifest, null, 2)),
      encode(canonicalizeJcs({ ...manifest, format: "ductura.process-portfolio.v2" })),
      encode(canonicalizeJcs({ ...manifest, works: [] })),
      encode("[]"),
      new Uint8Array([0xff]),
    ]) {
      files.set(PROCESS_PORTFOLIO_FILES.manifest, bytes);
      expect(verifyProcessPortfolio(files)).toEqual({ ok: false, reason: "manifest_malformed" });
    }
  });

  it("refuses a work whose record the manifest does not name as a file", () => {
    const files = built();
    const manifest = JSON.parse(text(files.get(PROCESS_PORTFOLIO_FILES.manifest)));
    manifest.works[0].record = "radovi/09/prenosivi-zapis.zip";
    files.set(
      PROCESS_PORTFOLIO_FILES.manifest,
      new TextEncoder().encode(canonicalizeJcs(manifest)),
    );
    expect(verifyProcessPortfolio(files)).toEqual({ ok: false, reason: "record_unlisted" });
  });
});
