// DOCS-CI-BRZO: the only paths a pull request may change and still skip the heavy
// CI work (the docs profile: format check and the document links in checks, no
// database job). Exact paths, no patterns: a path not listed here, a new
// document among them, is the full profile. A document goes on the list only when
// no tracked file outside docs/ and README.md reads it, names it or reads its
// folder; docs-allowlist.test.ts checks that against every tracked file. A
// listed path that no longer exists is harmless: deleting it is still docs.
// When in doubt, leave a document off: it then runs the full profile.
//
// Read by scope.ts from the base commit of a pull request (node: modules and
// this folder only), so a change here takes effect after merge.
export const DOCS_ONLY_PATHS: ReadonlySet<string> = new Set([
  "docs/PRVI-ADMINISTRATOR.md",
  "docs/contracts/analysis-v1.md",
  "docs/contracts/mentorship-consultations-v1.md",
  "docs/contracts/mentorship-follow-v1.md",
  "docs/contracts/origin-segments-v1.md",
  "docs/contracts/qualitative-materials-v1.md",
  "docs/contracts/questionnaire-export-v1.md",
  "docs/contracts/questionnaire-responses-v1.md",
  "docs/contracts/roster-import-v1.md",
  "docs/contracts/thesis-v1.md",
  "docs/nalazi/M1.7.md",
  "docs/nalazi/nacionalni-opseg/nac-f2-opt-izbor.md",
  "docs/nalazi/nacionalni-opseg/nac-spec-delta.md",
  "docs/nalazi/nacionalni-opseg/nac-spec-potpis.md",
  "docs/nalazi/ogranicenje-ip.md",
  "docs/plan/kartice/SRV-8D.md",
  "docs/plan/kartice/SRV-9E.md",
  "docs/plan/kartice/WEB-10C.md",
  "docs/plan/kartice/WEB-8C.md",
  "docs/plan/kartice/WEB-9B.md",
  "docs/plan/kartice/WEB-9E.md",
  "docs/plan/osnovica-b/OSN-B1.md",
  "docs/plan/osnovica-b/OSN-B2.md",
  "docs/plan/osnovica-b/OSN-B3.md",
  "docs/plan/osnovica-b/OSN-B5.md",
  "docs/plan/osnovica-b/OSN-B6.md",
  "docs/plan/osnovica-b/OSN-T1.md",
  "docs/plan/osnovica-b/OSN-T2.md",
]);
