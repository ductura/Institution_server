// IZVOZ-PORAVNANJE-SRV: version 2 of our printing brings the faculty's justified text. Each hash
// below names the releases of the rules it covers, so a new release never moves it. Until the first
// real user (owner's decision of 2026-12-31, no old works, ductura/.github#383) an intended change
// of the version 1 files updates the hash, with the reason in the PR; from then on it needs a new
// version. Changed so far by #2214 (heading numbers of a v5 work are marked in the DOCX), by the
// rulebook margins printing where the margins rule is not verified, by ED-NOV-02 (a v5 DOCX
// states the title of the work in its properties; nothing on the page moves) and by ED-POB-117-SRV
// (the heading numbers of a v5 work are marked in the ODT too; nothing on the page moves).
import { createHash } from "node:crypto";

import { expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import {
  facultyFormatOf,
  LEKTA_CATALOG,
  LEKTA_FIRST_RELEASE,
  LEKTA_HISTORY,
  LEKTA_RELEASE,
  lektaRulesOf,
  type FacultyFormat,
} from "../../../server/domain/index.ts";
import { pageSetupOf, renderWorkDocx, renderWorkOdt } from "../../../server/downloads/index.ts";

const text = (value: string) => [{ type: "text", text: value, marks: [] }];
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const BODY = JSON.stringify({
  schemaVersion: 5,
  sources: [],
  nodes: [
    { type: "heading", id: id(1), level: 1, children: text("Izmišljeni naslov") },
    { type: "paragraph", id: id(2), children: text("Izmišljeni odlomak.") },
    { type: "paragraph", id: id(3), align: "left", children: text("Lijevo poravnan.") },
    { type: "bulletItem", id: id(4), children: text("Stavka popisa.") },
    { type: "quote", id: id(5), children: text("Izmišljeni navod.") },
  ],
});

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const TARGETS = ["general", "word"] as const;
const RELEASES = [...new Set([LEKTA_FIRST_RELEASE, LEKTA_RELEASE])];
const IDS = [
  ...new Set([
    ...Object.keys(LEKTA_CATALOG),
    ...LEKTA_HISTORY.flatMap((entry) => Object.keys(entry.profiles)),
  ]),
].sort();
const formatsOf = (releases: readonly string[]): readonly FacultyFormat[] =>
  releases.flatMap((release) =>
    IDS.flatMap((profile) => {
      const rules = lektaRulesOf(profile, release);
      return rules === null ? [] : [facultyFormatOf(profile, rules)];
    }),
  );
const FORMATS = formatsOf(RELEASES);

/** The files of a page: the ODT of the general one, the DOCX of Word's. */
function fileOf(
  pageSetup: ReturnType<typeof pageSetupOf>,
  target: (typeof TARGETS)[number],
): Uint8Array {
  const input = {
    body: BODY,
    revision: 1,
    savedAt: "2026-11-27T22:41:00.000Z",
    labels: merlinHr.exportLabels,
    pageSetup,
    citations: { kind: "styled", style: "fpzg" },
  } as const;
  const file = target === "word" ? renderWorkDocx(input) : renderWorkOdt(input);
  if (file.status !== "rendered") throw new Error(file.reason);
  return file.bytes;
}

it.each([
  {
    packages: "1.0.0 and 2.2.95",
    releases: [LEKTA_FIRST_RELEASE, "dc6ed2be5f5e"],
    hash: "222d674b1b884f5be445f0d405624248c600203c897453551351ffdf68fd4f18",
  },
  {
    packages: "2.2.96",
    releases: ["3baea761eca2"],
    hash: "dba325ba2aeab2a18eb8220d7d2d8860fbe2ee5e212bec1db0650eb1a3813c23",
  },
])("keeps the page and the file of every profile of $packages under version 1", (pinned) => {
  const formats = formatsOf(pinned.releases);
  expect(formats.length).toBeGreaterThanOrEqual(479);
  // Many profiles share a page, and a file is made of nothing but its page here: each page once.
  const files = new Map<string, string>();
  const all = createHash("sha256");
  for (const format of formats)
    for (const target of TARGETS) {
      const page = pageSetupOf(format, target, 1);
      const key = `${target} ${JSON.stringify(page)}`;
      const file = files.get(key) ?? sha(fileOf(page, target));
      files.set(key, file);
      all.update(`${format.profileId} ${format.packageVersion} ${key} ${file}\n`);
    }
  expect(all.digest("hex")).toBe(pinned.hash);
});

it("adds nothing but the justified text under version 2, and only by a verified rule", () => {
  const justified = new Set<string>();
  for (const format of FORMATS) {
    const rules = format.rules.filter(
      (rule) =>
        rule.status === "verified" &&
        new RegExp(`^${format.profileId}--justify(-|$)`, "u").test(rule.ruleId),
    );
    for (const target of TARGETS) {
      const { justified: both, ...rest } = pageSetupOf(format, target, 2);
      expect(rest).toEqual(pageSetupOf(format, target, 1));
      expect(both).toBe(
        rules.length > 0 && rules.every((rule) => rule.value === true) ? true : undefined,
      );
      if (both) justified.add(format.profileId);
    }
  }
  expect(justified.size).toMatchInlineSnapshot(`212`);
});
