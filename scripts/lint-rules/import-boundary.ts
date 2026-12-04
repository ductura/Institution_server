import path from "node:path";
import type { Rule } from "eslint";

type Node = Rule.Node;
type Source = {
  type: string;
  value?: unknown;
  expressions?: unknown[];
  quasis?: { value: { cooked?: string | null } }[];
};

/** The literal text of an import source, or null when it is not a static string. */
function staticText(source: Source | null | undefined): string | null {
  if (!source) return null;
  if (source.type === "Literal" && typeof source.value === "string") return source.value;
  if (source.type === "TemplateLiteral" && source.expressions?.length === 0) {
    return source.quasis?.[0]?.value.cooked ?? null;
  }
  return null;
}

/**
 * The JSON imports: data that @ductura/contracts publishes and the server
 * reads, the error catalogue (DAN-928) and where a failed login ends
 * (DAN-1081), each imported only by its file, with this exact specifier and the single attribute `type: "json"`. A named pair, never a
 * pattern (a file may name a closed list of exact specifiers); no-dynamic-load (DAN-770) still checks the same import on its own.
 */
export const JSON_IMPORTS: Readonly<Record<string, string | readonly string[]>> = Object.freeze({
  "server/contracts/routes/platform.ts": "./error-catalog.json",
  // DAN-1081: where a failed login ends, published as auth/sign-in-failure.json.
  "server/contracts/routes/auth.ts": "./sign-in-failure.json",
  // SRV-V22-ISVU-PORT: the invented courses and people of the synthetic ISVU source,
  // kept in JSON because server code may not hold text with non-ASCII letters.
  "server/external/isvu/synthetic-isvu.ts": "./synthetic-isvu-data.json",
  // SRV-LEKTA-VEZA: the per-profile Lekta rule packages, one named file each
  // (tests/unit/lekta/catalog.test.ts keeps this list equal to paketi/).
  "server/domain/lekta/catalog.ts": Object.freeze([
    "./paketi/adu-produkcija-diplomski.json",
    "./paketi/agr-diplomski.json",
    "./paketi/agr-doktorski.json",
    "./paketi/agr-zavrsni.json",
    "./paketi/alu-diplomski.json",
    "./paketi/alu-doktorski.json",
    "./paketi/alu-grafika-diplomski.json",
    "./paketi/alu-kiparstvo-diplomski.json",
    "./paketi/alu-konzerviranje-diplomski.json",
    "./paketi/alu-slikarstvo-diplomski.json",
    "./paketi/apuri-diplomski.json",
    "./paketi/apuri-zavrsni.json",
    "./paketi/arca-zavrsni.json",
    "./paketi/arh-diplomski.json",
    "./paketi/aspira-diplomski.json",
    "./paketi/aspira-diplomski-en.json",
    "./paketi/aspira-zavrsni.json",
    "./paketi/aspira-zavrsni-en.json",
    "./paketi/bak-diplomski.json",
    "./paketi/bak-zavrsni.json",
    "./paketi/biolos-diplomski.json",
    "./paketi/biolos-zavrsni.json",
    "./paketi/dizajn-diplomski.json",
    "./paketi/effectus-diplomski.json",
    "./paketi/effectus-seminarski.json",
    "./paketi/effectus-zavrsni.json",
    "./paketi/efos-diplomski.json",
    "./paketi/efos-doktorski.json",
    "./paketi/efos-opci-akademski-rad.json",
    "./paketi/efos-specijalisticki.json",
    "./paketi/efos-zavrsni.json",
    "./paketi/efri-diplomski.json",
    "./paketi/efri-specijalisticki.json",
    "./paketi/efri-zavrsni.json",
    "./paketi/efst-diplomski.json",
    "./paketi/efst-opci-akademski-rad.json",
    "./paketi/efst-zavrsni.json",
    "./paketi/efzg-diplomski.json",
    "./paketi/efzg-seminarski.json",
    "./paketi/efzg-specijalisticki.json",
    "./paketi/efzg-strucni-racunovodstvo.json",
    "./paketi/efzg-zavrsni.json",
    "./paketi/erf-diplomski.json",
    "./paketi/evtos-diplomski.json",
    "./paketi/evtos-zavrsni.json",
    "./paketi/fbf-specijalisticki.json",
    "./paketi/fer-diplomski.json",
    "./paketi/fer-doktorski.json",
    "./paketi/fer-zavrsni.json",
    "./paketi/ffrz-bakalaureatski.json",
    "./paketi/ffrz-diplomski.json",
    "./paketi/ffzg-arheologija-graduate.json",
    "./paketi/ffzg-etnologija-graduate.json",
    "./paketi/ffzg-filozofija-diplomski.json",
    "./paketi/ffzg-informacijske-zavrsni.json",
    "./paketi/ffzg-kroatistika-graduate.json",
    "./paketi/ffzg-lingvistika-diplomski.json",
    "./paketi/ffzg-pedagogija-graduate.json",
    "./paketi/ffzg-povijest-umjetnosti-diplomski.json",
    "./paketi/ffzg-psihologija-diplomski.json",
    "./paketi/ffzg-sociologija-diplomski.json",
    "./paketi/ffzg-svedski-zavrsni.json",
    "./paketi/fhs-diplomski.json",
    "./paketi/fhs-zavrsni.json",
    "./paketi/fkit-diplomski.json",
    "./paketi/fkit-zavrsni.json",
    "./paketi/foi-diplomski.json",
    "./paketi/foi-zavrsni.json",
    "./paketi/fpz-diplomski.json",
    "./paketi/fpz-zavrsni.json",
    "./paketi/fsb-diplomski.json",
    "./paketi/fsb-opci-akademski-rad.json",
    "./paketi/fsb-zavrsni.json",
    "./paketi/geof-diplomski.json",
    "./paketi/geof-doktorski.json",
    "./paketi/grad-diplomski.json",
    "./paketi/grad-zavrsni.json",
    "./paketi/grf-diplomski.json",
    "./paketi/grf-zavrsni.json",
    "./paketi/kbf-diplomski.json",
    "./paketi/kbf-zavrsni.json",
    "./paketi/kif-doktorski.json",
    "./paketi/mef-diplomski.json",
    "./paketi/mef-doktorski.json",
    "./paketi/muza-diplomski.json",
    "./paketi/pbf-diplomski.json",
    "./paketi/pmf-geofizika-graduate.json",
    "./paketi/pravo-socijalna-politika-diplomski.json",
    "./paketi/pravo-socijalne-djelatnosti-doktorski.json",
    "./paketi/pravo-socijalne-djelatnosti-specijalisticki.json",
    "./paketi/pravo-socijalni-opci-akademski-rad.json",
    "./paketi/pravo-socijalni-rad-diplomski.json",
    "./paketi/pravo-socijalni-rad-zavrsni.json",
    "./paketi/rgnf-diplomski.json",
    "./paketi/rgnf-zavrsni.json",
    "./paketi/sfzg-diplomski.json",
    "./paketi/simet-zavrsni.json",
    "./paketi/sumfak-diplomski.json",
    "./paketi/sumfak-zavrsni.json",
    "./paketi/ttf-diplomski.json",
    "./paketi/ttf-dizajn-diplomski.json",
    "./paketi/ttf-dizajn-zavrsni.json",
    "./paketi/ttf-zavrsni.json",
    "./paketi/ufzg-diplomski.json",
    "./paketi/ufzg-zavrsni.json",
    "./paketi/vef-diplomski.json",
  ]),
});

type Attribute = { key?: { name?: string; value?: unknown }; value?: { value?: unknown } };

function isJsonImport(node: Node, file: string, spec: string): boolean {
  if (node.type !== "ImportDeclaration" || !Object.hasOwn(JSON_IMPORTS, file)) return false;
  const allowed = JSON_IMPORTS[file];
  if (typeof allowed === "string" ? allowed !== spec : !allowed?.includes(spec)) return false;
  const attributes = (node as { attributes?: Attribute[] }).attributes ?? [];
  const [only] = attributes;
  const key = only?.key?.name ?? only?.key?.value;
  return attributes.length === 1 && key === "type" && only?.value?.value === "json";
}

/**
 * A relative import that leaves the importing file's folder must name exactly
 * `<folder>/index.ts`: another folder is reached only through its index.
 * Package and `node:` imports are not checked. A dynamic import whose source
 * is not a static string cannot be checked and is reported.
 */
export const importBoundary: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: { description: "Another folder is imported only through its index.ts" },
    messages: {
      boundary: "Import '{{spec}}' reaches into another folder; import its index.ts instead.",
      extension: "Relative import '{{spec}}' must name a .ts file.",
      dynamic: "Dynamic import with a computed source cannot be checked; use a static string.",
      form: "Import '{{spec}}' uses a form the boundary check cannot verify (absolute on any OS, file:, or containing \\, ?, # or %).",
    },
    schema: [],
  },
  create(context) {
    const from = path.dirname(context.filename);
    const file = path.relative(context.cwd, context.filename).split(path.sep).join("/");

    function check(node: Node, spec: string): void {
      // Node and TypeScript read "\\" as "/" and strip "?" and "#"; path.resolve does not.
      const relative = /^\.\.?(?:[/\\]|$)/.test(spec);
      // Absolute on any OS: "/x", "file:", a drive letter ("C:/x", "C:\\x") or UNC ("\\\\host", "//host").
      if (/^(?:[/\\]|file:|[a-z]:[/\\])/i.test(spec) || (relative && /[\\?#%]/.test(spec))) {
        context.report({ node, messageId: "form", data: { spec } });
        return;
      }
      if (!relative) return;
      if (isJsonImport(node, file, spec)) return;
      if (!spec.endsWith(".ts")) {
        context.report({ node, messageId: "extension", data: { spec } });
        return;
      }
      const target = path.resolve(from, spec);
      if (path.dirname(target) !== from && path.basename(target) !== "index.ts") {
        context.report({ node, messageId: "boundary", data: { spec } });
      }
    }

    function checkSource(node: Node, source: Source | null | undefined, dynamic: boolean): void {
      const spec = staticText(source);
      if (spec !== null) check(node, spec);
      else if (dynamic) context.report({ node, messageId: "dynamic" });
    }

    return {
      ImportDeclaration: (node) => checkSource(node, node.source, false),
      ExportNamedDeclaration: (node) => checkSource(node, node.source, false),
      ExportAllDeclaration: (node) => checkSource(node, node.source, false),
      ImportExpression: (node) => checkSource(node, node.source as Source, true),
      CallExpression(node) {
        if (node.callee.type === "Identifier" && node.callee.name === "require") {
          checkSource(node, node.arguments[0] as Source | undefined, true);
        }
      },
      // TypeScript-only forms: `typeof import("x")` and `import x = require("x")`.
      TSImportType(node: Node & { source?: Source }) {
        checkSource(node, node.source, true);
      },
      TSExternalModuleReference(node: Node & { expression?: Source }) {
        checkSource(node, node.expression, true);
      },
    };
  },
};
