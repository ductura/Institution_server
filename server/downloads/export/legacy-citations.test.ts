// LEKTA-IZVOZ-STIL (DAN-1678, attack plan Ductus#2090, scenarios 10, 19, 20 and 23): until they take
// the style of the work, four packages and the exact text print the citations as before. The
// fingerprints below come from the code before this change, so those files are the same bytes; so
// is every export of a work that cites nothing, whatever its style. A new caller of the legacy
// print has to be named here. Every value is invented.
import { createHash } from "node:crypto";
import { globSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import type { ExportCitations, VersionedDocument } from "../../domain/index.ts";
import { renderWorkFiles } from "../merlin/files/index.ts";
import { renderWorkDocx } from "./work-docx.ts";
import { renderWorkOdt } from "./work-odt.ts";
import { renderWorkText } from "./work-text.ts";
import { createSnapshotPdf, freezePdfSource } from "./pdf/index.ts";

const ROOT = new URL("../../../", import.meta.url);
const labels = merlinHr.exportLabels;
const LEGACY: ExportCitations = { kind: "legacy" };
const sha = (bytes: Uint8Array | string) =>
  createHash("sha256").update(bytes).digest("hex").slice(0, 16);
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const text = (value: string) => ({ type: "text", text: value, marks: [] });

const { cases } = JSON.parse(
  readFileSync(new URL("server/domain/citation/examples.json", ROOT), "utf8"),
) as { cases: { name: string; document: VersionedDocument }[] };
const cited = (name: string) => cases.find((item) => item.name === name)!.document;

/** A work without a citation; `sources` holds one nobody cites. */
const plain = (schemaVersion: number) =>
  ({
    schemaVersion,
    nodes: [
      { type: "heading", id: uuid(1), level: 1, children: [text("Izmišljeni uvod")] },
      { type: "paragraph", id: uuid(2), children: [text("Izmišljena rečenica.")] },
    ],
    ...(schemaVersion === 1
      ? {}
      : {
          sources: (
            cited("sve vrste izvora i ponovljen navod") as { sources: unknown[] }
          ).sources.slice(0, 1),
        }),
  }) as unknown as VersionedDocument;

const work = (document: VersionedDocument, citations: ExportCitations) => ({
  body: JSON.stringify(document),
  revision: 3,
  savedAt: "2026-12-01T10:00:00.000Z",
  labels,
  citations,
});

function rendered(file: ReturnType<typeof renderWorkDocx> | ReturnType<typeof renderWorkOdt>) {
  if (file.status !== "rendered") return file.reason;
  return `${file.snapshotSha256.slice(0, 16)} ${sha(file.bytes)}`;
}

async function repositoryDocx(document: VersionedDocument) {
  const snapshot = await freezePdfSource({
    body: JSON.stringify(document),
    kind: "submitted",
    cover: { institution: "Demo", unit: "", workType: "", student: "", mentor: "" },
    expiresAt: "2026-12-02T10:00:00.000Z",
    citations: LEGACY,
  });
  const { docx } = await createSnapshotPdf(snapshot!, labels, async (file) => file);
  return `${snapshot!.sha256.slice(0, 16)} ${sha(docx)}`;
}

const versions = [...new Set(cases.map(({ document }) => document.schemaVersion))].map((version) =>
  cases.find(({ document }) => document.schemaVersion === version)!,
);

describe("the packages that do not take the style yet", () => {
  it("print the citations as before", async () => {
    const files: Record<string, unknown> = {};
    for (const { document } of versions) {
      const merlin = await renderWorkFiles({ document, student: "Demo Osoba", labels });
      const exact = renderWorkText(JSON.stringify(document), labels, merlinHr.savedText);
      files[`v${document.schemaVersion}`] = {
        "Google Docs, osobni podaci": rendered(renderWorkDocx(work(document, LEGACY))),
        repozitorij: await repositoryDocx(document),
        "Merlin DOCX": sha(merlin.docx),
        "Merlin PDF": sha(merlin.pdf),
        "točan tekst": exact === null ? null : sha(exact.bytes),
      };
    }
    expect(files).toMatchInlineSnapshot(`
      {
        "v4": {
          "Google Docs, osobni podaci": "64a3c956a1b7c041 613b1ded4af9a56e",
          "Merlin DOCX": "69eede9047d410aa",
          "Merlin PDF": "119f3da406701126",
          "repozitorij": "3aeb0ee49b31278f 84bf790df8f0e880",
          "točan tekst": "a4a37d0dc39fd257",
        },
        "v5": {
          "Google Docs, osobni podaci": "038b7cf94b6d6942 9349b979539b934a",
          "Merlin DOCX": "4e337d6cb56d2b94",
          "Merlin PDF": "0816c25d0207f861",
          "repozitorij": "6065d78a0a2a6af5 3b6430ff9fc4b002",
          "točan tekst": "3507b98fa45f1018",
        },
      }
    `);
  });
});

describe("a work without a citation", () => {
  const files = (version: number, citations: ExportCitations) => ({
    docx: rendered(renderWorkDocx(work(plain(version), citations))),
    odt: rendered(renderWorkOdt(work(plain(version), citations))),
  });
  const each = [1, 2, 3, 4, 5];

  it("keeps the DOCX and ODT it had", () => {
    const styled = each.map((version) => files(version, { kind: "styled", style: "ieee" }));
    expect(styled).toMatchInlineSnapshot(`
      [
        {
          "docx": "056aa18f297c3f1b 728b63d6b4851e44",
          "odt": "056aa18f297c3f1b a529c9b2eb234db8",
        },
        {
          "docx": "7d1af37c099078e8 728b63d6b4851e44",
          "odt": "7d1af37c099078e8 a529c9b2eb234db8",
        },
        {
          "docx": "83b1c126e2928ebe 728b63d6b4851e44",
          "odt": "83b1c126e2928ebe a529c9b2eb234db8",
        },
        {
          "docx": "25f159bcf2c66662 728b63d6b4851e44",
          "odt": "25f159bcf2c66662 a529c9b2eb234db8",
        },
        {
          "docx": "d5bfb547de930d1d 30d36c6da3eb2ac7",
          "odt": "d5bfb547de930d1d 76dfb7555ac6a5fb",
        },
      ]
    `);
  });

  it.each(each)("of version %i is the same in every style", (version) => {
    for (const style of ["ieee", "fusnote", "fpzg"] as const)
      expect(files(version, { kind: "styled", style })).toEqual(files(version, LEGACY));
  });
});
