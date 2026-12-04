import type { ESLint } from "eslint";
import { kebabCaseFilename, onlyTs, testFileSuffix } from "./file-name.ts";
import { noFakeServerImport } from "./fake-server-boundary.ts";
import { areaBoundary } from "./area-boundary.ts";
import { importBoundary } from "./import-boundary.ts";
import { noDynamicLoad } from "./dynamic-load.ts";
import { noHardcodedText } from "./hardcoded-text.ts";
import { renamedImportName } from "./renamed-import-name.ts";

/** Repository-local ESLint rules, registered under the `local` plugin name. */
export const localPlugin: ESLint.Plugin = {
  meta: { name: "local" },
  rules: {
    "kebab-case-filename": kebabCaseFilename,
    "test-file-suffix": testFileSuffix,
    "only-ts": onlyTs,
    "import-boundary": importBoundary,
    "area-boundary": areaBoundary,
    "no-fake-server-import": noFakeServerImport,
    "no-dynamic-load": noDynamicLoad,
    "no-hardcoded-text": noHardcodedText,
    "renamed-import-name": renamedImportName,
  },
};
export { databaseBoundaryPlugin, PG_SPECIFIER } from "./database-boundary.ts";
export {
  AREA_IMPORTS,
  areaOf,
  ENTRY,
  isAllowedLocaleImport,
  LOCALE_IMPORT_ALLOWED,
} from "./area-boundary.ts";
export {
  DYNAMIC_LOAD_ALLOWED,
  IMPORT_META,
  KEY_LITERAL_ALLOWED,
  LOADER_GLOBALS,
  NODE_IMPORTS_ALLOWED,
} from "./dynamic-load.ts";
export {
  BUILDER_NAMES,
  dataUrlProblem,
  DECODER_ALLOWED,
  isExempt,
  repoPath,
  TEXT_EXEMPT,
  TEXT_TRANSITIONAL,
  textProblem,
} from "./hardcoded-text.ts";
export {
  dataUrlFindings,
  dataUrlHeadSplit,
  MAX_DEPTH,
  MAX_TEXTS,
  MAX_URL_LENGTH,
  normalizeUrlInput,
  typeKind,
} from "./data-url.ts";
export { TEST_ONLY_RE } from "./fake-server-boundary.ts";
export { COPIED_LINT_RULES, COPIED_LINT_TRANSITIONAL } from "./copied-transitional.ts";
// SRV-LEKTA-VEZA: the JSON import list, for tests/unit/lekta/catalog.test.ts.
export { JSON_IMPORTS } from "./import-boundary.ts";
