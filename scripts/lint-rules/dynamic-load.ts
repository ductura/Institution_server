// No production code in server/ loads a module other than by a static import
// (S-1A-c, DAN-770; docs/server-map.md §2). An allow-list, not a list of
// bypasses: every value reference to a global that can load or run code is
// reported unless the file and the exact `name.member` are listed in
// DYNAMIC_LOAD_ALLOWED, and a static import must name a relative file inside
// server/, a listed node: module or a package from `dependencies`. An alias, a
// destructuring or a computed key is therefore not a `name.member` and fails
// with no rule of its own. Test files (*.test.ts) are not linted by this rule:
// production code cannot import them (local/no-fake-server-import, testCode),
// and tests/lint/dynamic-load.test.ts checks both sets cover all of server/.
//
// The keys of FORBIDDEN_KEYS (the Function constructor, a native engine
// loader) fail at the level of a name, not of a syntactic form (DAN-773,
// contract Ductus#1836 c.6894826454): every Identifier, PrivateIdentifier and
// JSXIdentifier with that name fails wherever it stands (a binding, a member,
// a key, an export, an enum member, a namespace, a label, a type), and so does
// any string literal or template piece that contains one, whatever its parent,
// so Reflect.get(fn, "constructor") fails too. The one exception is the key
// `constructor` of a class constructor (MethodDefinition, kind "constructor").
// What the rule cannot see: a key built at run time ("constr" + "uctor", fn[k]
// with k from a join, a lookup by descriptor value) and the internals of
// dependencies. Both need a runtime guard, not lint: DAN-772
// (--disallow-code-generation-from-strings).
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import type { Rule, Scope } from "eslint";
import { isAllowedLocaleImport } from "./area-boundary.ts";

type Node = Rule.Node;
type Loose = {
  type: string;
  name?: string;
  value?: unknown;
  computed?: boolean;
  declare?: boolean;
  async?: boolean;
  generator?: boolean;
  kind?: string;
  object?: unknown;
  property?: Loose;
  key?: Loose;
  meta?: Loose;
  parent?: Loose;
  expressions?: unknown[];
  quasis?: { value: { cooked?: string | null } }[];
  source?: Loose | null;
  importKind?: string;
  specifiers?: Loose[];
  local?: Loose;
  exportKind?: string;
  declaration?: Loose | null;
  moduleReference?: Loose;
  imported?: Loose;
  exported?: Loose;
  callee?: Loose;
  arguments?: unknown[];
  id?: Loose;
  init?: unknown;
};

/** Globals that can load a module or run a string as code. */
export const LOADER_GLOBALS: readonly string[] = [
  ...["process", "globalThis", "global", "require", "module", "exports", "eval", "Function"],
];
/** The pseudo-global of MetaProperty `import.meta`. */
export const IMPORT_META = "import.meta";
const PDF_WORKER = "server/import/pdf/worker.ts";
const OPS_NETWORK = "server/http/ops-certificates/network.ts";
const BACKUP_STREAMS = "server/backup/process-streams.ts";
const PDF_WORKER_URLS: readonly string[] = ["./worker.ts", "./pdf-import-worker.js"];

/**
 * The only files that may use a loader global, each only as `name.member`
 * with the members listed (DAN-770 contract, Ductus#1836 c.6891713609 §2).
 * Keys are exact repository paths; another name or letter case fails.
 */
export const DYNAMIC_LOAD_ALLOWED: Readonly<
  Record<string, Readonly<Record<string, readonly string[]>>>
> = {
  // The watch thread of the attempt fence: the monotonic clock, and the kill
  // of its own process (DAN-822-4, Ductus#1836 c.6948159989).
  "server/database/queue/attempt-fence-watch.ts": { process: ["hrtime", "kill", "pid"] },
  // ADR import-contract D4: locate the fixed source and bundled worker entry.
  [PDF_WORKER]: { [IMPORT_META]: ["url"] },
  // The entry point reads the environment and sets the exit code (S-1B-a, DAN-775).
  // On shutdown it listens to SIGTERM and SIGINT and exits with a code (S-1B-c, DAN-778).
  // The working directory is the repository root the development signer's seed
  // must stay out of, as in Ductus ingest-deps.ts (DAN-815 c).
  "server/server.ts": { process: ["env", "exitCode", "exit", "on", "off", "cwd"] },
  // The worker process's entry point: the same, for its own start and SIGTERM (F4-PM2-R01B).
  "server/worker-main.ts": { process: ["env", "exitCode", "exit", "on", "cwd"] },
  // The logs hook waits for stdout and stderr to drain (S-1B-c, DAN-778).
  "server/http/shutdown.ts": { process: ["stdout", "stderr"] },
  "server/config/environment.ts": { process: ["env"] },
  "server/database/index.ts": { process: ["env"] },
  "server/database/plain-label-check.ts": {
    process: ["env", "argv", "exitCode"],
    [IMPORT_META]: ["url"],
  },
  "server/external/keys/development-ed25519-signer.ts": { process: ["env"] },
  "server/external/keys/persistent-development-ed25519-signer.ts": { process: ["platform"] },
  "server/external/srce-auth/config.ts": { process: ["env"] },
  "server/external/storage/evidence-storage-config.ts": { process: ["env"] },
  "server/external/storage/s3-evidence-payload-store.ts": {
    process: ["env"],
    globalThis: ["fetch"],
  },
  "server/domain/document/snapshot.ts": { globalThis: ["crypto"] },
  // The notice fingerprint of the Ductus copy (SHA-256 of WebCrypto, as snapshot.ts).
  "server/domain/notice/fingerprint.ts": { globalThis: ["crypto"] },
  // The spike flag of conditional validity, read as in Ductus until revision
  // requests take it from server/config (copied with the Ductus backend).
  "server/domain/collaboration/conditional-validity.ts": { process: ["env"] },
  // The default environment of two readers of the Ductus copy; callers in tests pass their own.
  "server/evidence/payload-reader.ts": { process: ["env"] },
  "server/projection/process-summary.ts": { process: ["env"] },
  "server/domain/forensics/crypto.ts": { globalThis: ["crypto"] },
  "server/domain/forensics/evidence-chain-v2.ts": { globalThis: ["crypto"] },
  "server/domain/forensics/evidence-checkpoint-v2.ts": { globalThis: ["crypto"] },
  "server/domain/forensics/evidence-log-merkle.ts": { globalThis: ["crypto"] },
  "server/domain/forensics/evidence-receipt.ts": { globalThis: ["crypto"] },
  "server/domain/forensics/evidence-receipt-verifier.ts": {
    globalThis: ["crypto", "structuredClone", "atob", "btoa"],
  },
  "server/domain/forensics/submission-receipt.ts": { globalThis: ["crypto"] },
  "server/domain/forensics/submission-receipt-v2.ts": { globalThis: ["crypto"] },
  "server/domain/forensics/submission-receipt-verifier-v2.ts": { globalThis: ["crypto"] },
  "server/domain/forensics/golden-vectors/load.ts": { [IMPORT_META]: ["url"] },
  "server/contracts/generated/fake-server/index.ts": { [IMPORT_META]: ["url"] },
};

/**
 * Keys that reach a loader from an allowed value: `constructor` gives the
 * Function constructor of any function, and `setEngine` of node:crypto loads a
 * native library.
 */
export const FORBIDDEN_KEYS: readonly string[] = ["constructor", "setEngine"];
/**
 * The only places a forbidden key may stand as a string: an element of the
 * array in `const <binding> = new Set([...])` at the top of the file, with the
 * global Set. Nothing else in that file is exempt (spread, argument, key).
 */
export const KEY_LITERAL_ALLOWED: Readonly<
  Record<string, { readonly binding: string; readonly keys: readonly string[] }>
> = {
  // FORBIDDEN_KEYS of the edit-step validator: keys a payload may not carry.
  "server/domain/document/edit-step.ts": { binding: "FORBIDDEN_KEYS", keys: ["constructor"] },
};

/** node: modules production server code may import, always with the prefix. */
export const NODE_MODULES: readonly string[] = [
  ...["crypto", "fs", "fs/promises", "path", "url", "util", "http", "async_hooks"],
  // net.Server.close stops listening without ending connections that still
  // write a body (server/http/start.ts, S-1B-c, DAN-778); it loads no code.
  "net",
];
/**
 * node: modules outside NODE_MODULES that one exact file may import, each only
 * as `import { name } from "<spec>"` with the names listed: no alias, no
 * namespace, default or bare import, no `export ... from`, and the name is never
 * exported again. Keys are exact repository paths and full specifiers, read as
 * own properties only (orchestrator decision A on DAN-822, Ductus#1836
 * c.6948159989).
 */
export const NODE_IMPORTS_ALLOWED: Readonly<
  Record<string, Readonly<Record<string, readonly string[]>>>
> = {
  // The watch thread of the attempt fence takes its shared cell (DAN-822-4).
  "server/database/queue/attempt-fence-watch.ts": { "node:worker_threads": ["workerData"] },
  // ADR import-contract D4: isolate untrusted PDFs behind time and heap limits.
  [PDF_WORKER]: { "node:worker_threads": ["isMainThread", "parentPort", "Worker", "workerData"] },
  // The operator's read of TLS expiry and mail records: one handshake a host and
  // DNS lookups (OPR-CER-1-SRV, orchestrator decision Ductus#2077 c.7929457547).
  [OPS_NETWORK]: { "node:dns/promises": ["Resolver"], "node:tls": ["connect"] },
  // Capture a tool's output before it exits, with backpressure until encryption starts.
  [BACKUP_STREAMS]: { "node:stream": ["PassThrough"], "node:stream/promises": ["pipeline"] },
};

// An own property only, so a key of Object.prototype is never an entry.
function own<T>(table: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return table !== undefined && Object.hasOwn(table, key) ? table[key] : undefined;
}

// A package subpath: plain segments, no ".", ".." or empty segment.
const SUBPATH_RE = /^[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/u;

const dependencyCache = new Map<string, readonly string[]>();
/** The `dependencies` of the package.json in `root` (not devDependencies). */
export function runtimeDependencies(root: string): readonly string[] {
  let names = dependencyCache.get(root);
  if (names === undefined) {
    const manifest = JSON.parse(readFileSync(posix.join(root, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
    };
    names = Object.keys(manifest.dependencies ?? {});
    dependencyCache.set(root, names);
  }
  return names;
}

// `\u{…}` and `\uXXXX` escapes as the characters they stand for.
function decodeUnicodeEscapes(text: string): string {
  return text.replace(/\\u\{([0-9a-fA-F]+)\}|\\u([0-9a-fA-F]{4})/gu, (whole, braced, plain) => {
    const code = Number.parseInt(String(braced ?? plain), 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

// A binding only declared for the type checker (`declare const require`,
// `declare global { var process }`) is still the real global at run time.
function isAmbient(variable: Scope.Variable): boolean {
  return variable.defs.every((def) => {
    for (let node = def.node as Loose | undefined; node; node = node.parent) {
      if (node.declare === true) return true;
      if (node.type === "TSModuleDeclaration" && node.kind === "global") return true;
    }
    return false;
  });
}

// `typeof x` in a type is erased at emit time and loads nothing.
function inTypeQuery(node: Loose): boolean {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.type === "TSTypeQuery") return true;
  }
  return false;
}

export const noDynamicLoad: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: { description: "Server code loads modules only by a static import (DAN-770)" },
    schema: [],
    messages: {
      global:
        "'{{name}}' is allowed only as {{name}}.<member> in the files of DYNAMIC_LOAD_ALLOWED (DAN-770).",
      dynamicImport: "import() is not allowed in server code; use a static import (DAN-770).",
      importRequire: "`import x = require()` is not allowed in server code (DAN-770).",
      module:
        "'{{spec}}' is not on the allow-list: a relative file in server/, an allowed node: module or a package from dependencies (DAN-770).",
      nodeExport:
        "A file that imports under NODE_IMPORTS_ALLOWED cannot export unlisted declarations (DAN-822-4).",
      backupStreamUse: "Use {{name}} only at its call site in encryptOutput.",
      key: "'{{key}}' reaches a loader (the Function constructor or a native engine) (DAN-770).",
    },
  },
  create(context) {
    const root = context.cwd.replace(/\\/g, "/");
    const file = posix.normalize(posix.relative(root, context.filename.replace(/\\/g, "/")));
    const allowed = DYNAMIC_LOAD_ALLOWED[file] ?? {};
    const dependencies = runtimeDependencies(root);

    // `name.member` with a non-computed member the file is allowed to use.
    function allowedUse(node: Loose, name: string): boolean {
      const parent = node.parent;
      if (parent?.type !== "MemberExpression" || parent.object !== node || parent.computed)
        return false;
      const member = parent.property?.type === "Identifier" ? parent.property.name : undefined;
      if (file === PDF_WORKER && name === IMPORT_META) {
        const target = parent.parent;
        const [relative, base] = target?.arguments ?? [];
        const path = relative as Loose | undefined;
        return (
          member === "url" &&
          target?.type === "NewExpression" &&
          target.callee?.type === "Identifier" &&
          target.callee.name === "URL" &&
          target.arguments?.length === 2 &&
          base === parent &&
          path?.type === "Literal" &&
          typeof path.value === "string" &&
          PDF_WORKER_URLS.includes(path.value)
        );
      }
      return member !== undefined && (allowed[name] ?? []).includes(member);
    }

    function allowedModule(spec: string, node?: Node): boolean {
      if (/^\.\.?\//u.test(spec)) {
        if (node !== undefined && isAllowedLocaleImport(file, node)) return true;
        const target = posix.normalize(posix.join(posix.dirname(file), spec));
        return target.startsWith("server/") && !target.split("/").includes("node_modules");
      }
      if (spec.startsWith("node:")) return NODE_MODULES.includes(spec.slice("node:".length));
      return dependencies.some(
        (name) =>
          spec === name ||
          (spec.startsWith(`${name}/`) && SUBPATH_RE.test(spec.slice(name.length + 1))),
      );
    }

    // Local names of the imports NODE_IMPORTS_ALLOWED let through.
    const listedImports = new Set<string>();
    const backupImports: Node[] = [];

    // `import { name } from "<spec>"`, every name on this file's list for spec.
    function listedImport(node: Node, spec: string): boolean {
      const names = own(own(NODE_IMPORTS_ALLOWED, file), spec);
      const declaration = node as unknown as Loose;
      const specifiers = declaration.specifiers ?? [];
      const ok =
        names !== undefined &&
        declaration.type === "ImportDeclaration" &&
        specifiers.length > 0 &&
        specifiers.every(
          (s) =>
            s.type === "ImportSpecifier" &&
            s.importKind !== "type" &&
            s.imported?.type === "Identifier" &&
            s.local?.name === s.imported.name &&
            names.includes(s.imported.name ?? ""),
        );
      if (ok) {
        for (const s of specifiers) listedImports.add(s.local?.name ?? "");
        if (file === BACKUP_STREAMS) backupImports.push(node);
      }
      return ok;
    }

    function checkSource(node: Node, source: Loose | null | undefined, kind?: string): void {
      if (!source || kind === "type") return;
      const spec = typeof source.value === "string" ? source.value : "";
      if (!allowedModule(spec, node) && !listedImport(node, spec))
        context.report({ node, messageId: "module", data: { spec } });
    }

    // A listed import cannot be re-exported through an alias, wrapper or container
    // (review and QA FAIL on #258). Check at the end so exports above the import count.
    const exportNodes: Node[] = [];

    function isPdfWorkerExport(node: Node): boolean {
      const named = node as unknown as Loose;
      const declaration = named.declaration;
      return (
        file === PDF_WORKER &&
        named.type === "ExportNamedDeclaration" &&
        declaration?.type === "FunctionDeclaration" &&
        declaration.id?.name === "readPdfInWorker" &&
        declaration.async === true &&
        declaration.generator !== true
      );
    }

    // The one export of the operator's network file: `export function createNetwork`.
    function isOpsNetworkExport(node: Node): boolean {
      const named = node as unknown as Loose;
      const declaration = named.declaration;
      return (
        file === OPS_NETWORK &&
        named.type === "ExportNamedDeclaration" &&
        declaration?.type === "FunctionDeclaration" &&
        declaration.id?.name === "createNetwork" &&
        declaration.async !== true &&
        declaration.generator !== true
      );
    }

    function isBackupStreamsExport(node: Node): boolean {
      const named = node as unknown as Loose;
      const declaration = named.declaration;
      const name = declaration?.id?.name;
      return (
        file === BACKUP_STREAMS &&
        named.type === "ExportNamedDeclaration" &&
        declaration?.type === "FunctionDeclaration" &&
        declaration.async === true &&
        declaration.generator !== true &&
        (name === "fileDigest" ||
          name === "checkDigest" ||
          name === "encryptOutput" ||
          name === "decryptInto")
      );
    }

    function isBackupStreamUse(reference: Loose): boolean {
      const construction = reference.name === "PassThrough";
      const expression = reference.parent;
      const binding = expression?.parent;
      const declaration = binding?.parent;
      const fn = declaration?.parent?.parent;
      return (
        expression?.callee === reference &&
        expression.type === (construction ? "NewExpression" : "CallExpression") &&
        binding?.type === "VariableDeclarator" &&
        binding.init === expression &&
        binding.id?.name === (construction ? "output" : "captured") &&
        declaration?.kind === "const" &&
        fn?.type === "FunctionDeclaration" &&
        fn.id?.name === "encryptOutput" &&
        fn.parent?.type === "ExportNamedDeclaration" &&
        fn.parent.declaration === fn
      );
    }

    function reportGlobal(node: Loose, name: string): void {
      if (inTypeQuery(node) || allowedUse(node, name)) return;
      context.report({ node: node as Node, messageId: "global", data: { name } });
    }

    // A name equal to a forbidden key, except the key of a class constructor.
    function checkName(node: Node): void {
      const name = (node as unknown as Loose).name;
      if (name === undefined || !FORBIDDEN_KEYS.includes(name)) return;
      const parent = (node as unknown as Loose).parent;
      if (
        name === "constructor" &&
        parent?.type === "MethodDefinition" &&
        parent.kind === "constructor" &&
        parent.key === (node as unknown) &&
        parent.computed !== true
      )
        return;
      context.report({ node, messageId: "key", data: { key: name } });
    }

    // The one data declaration of KEY_LITERAL_ALLOWED: the literal is a direct
    // element of `const <binding> = new Set([...])` at the top level, and Set
    // is the global (not a local class that could run the value).
    function isDataElement(node: Loose): boolean {
      const entry = KEY_LITERAL_ALLOWED[file];
      const array = node.parent;
      const created = array?.parent;
      const declarator = created?.parent;
      const declaration = declarator?.parent;
      return (
        entry !== undefined &&
        array?.type === "ArrayExpression" &&
        created?.type === "NewExpression" &&
        created.callee?.type === "Identifier" &&
        created.callee.name === "Set" &&
        created.arguments?.[0] === array &&
        declarator?.type === "VariableDeclarator" &&
        declarator.id?.type === "Identifier" &&
        declarator.id.name === entry.binding &&
        declarator.init === created &&
        declaration?.type === "VariableDeclaration" &&
        declaration.kind === "const" &&
        declaration.parent?.type === "Program" &&
        context.sourceCode
          .getScope(created as unknown as Node)
          .through.some((reference) => reference.identifier === created.callee)
      );
    }

    // Every string literal and every template piece that contains a forbidden
    // key fails, whatever its parent: no skipping by parent and no folding
    // (orchestrator decision on #45, c.6892342579). Only the direct elements
    // of the data declaration of KEY_LITERAL_ALLOWED are exempt.
    function checkText(node: Node, text: string, exempt: boolean): void {
      const key = FORBIDDEN_KEYS.find((name) => text.includes(name));
      if (key === undefined) return;
      if (exempt && text === key && KEY_LITERAL_ALLOWED[file]?.keys.includes(key) === true) return;
      context.report({ node, messageId: "key", data: { key } });
    }

    return {
      "Program:exit"() {
        if (listedImports.size > 0 || file === PDF_WORKER || file === OPS_NETWORK)
          for (const node of exportNodes)
            if (
              !isPdfWorkerExport(node) &&
              !isOpsNetworkExport(node) &&
              !isBackupStreamsExport(node)
            )
              context.report({ node, messageId: "nodeExport" });
        for (const declaration of backupImports) {
          for (const variable of context.sourceCode.getDeclaredVariables(declaration)) {
            for (const reference of variable.references) {
              if (!isBackupStreamUse(reference.identifier as Loose)) {
                context.report({
                  node: reference.identifier as Node,
                  messageId: "backupStreamUse",
                  data: { name: variable.name },
                });
              }
            }
          }
        }
        const globalScope = context.sourceCode.scopeManager?.globalScope;
        if (!globalScope) return;
        for (const reference of globalScope.through) {
          const id = reference.identifier as Loose;
          if (id.name !== undefined && LOADER_GLOBALS.includes(id.name)) reportGlobal(id, id.name);
        }
        // Declared names: a global from configuration or an ambient declaration.
        for (const scope of context.sourceCode.scopeManager?.scopes ?? []) {
          for (const variable of scope.variables) {
            if (!LOADER_GLOBALS.includes(variable.name)) continue;
            if (scope !== globalScope && !isAmbient(variable)) continue;
            for (const reference of variable.references) {
              reportGlobal(reference.identifier as Loose, variable.name);
            }
          }
        }
      },
      MetaProperty(node) {
        const meta = node as unknown as Loose;
        if (meta.meta?.name === "import" && meta.property?.name === "meta")
          reportGlobal(meta, IMPORT_META);
      },
      ImportExpression: (node) => context.report({ node, messageId: "dynamicImport" }),
      TSImportEqualsDeclaration(node: Node) {
        const reference = (node as unknown as Loose).moduleReference;
        if (reference?.type === "TSExternalModuleReference")
          context.report({ node, messageId: "importRequire" });
        // `export import x = n.a` is an export too.
        if ((node as unknown as { isExport?: boolean }).isExport === true) exportNodes.push(node);
      },
      ImportDeclaration: (node) =>
        checkSource(node, node.source as Loose, (node as Loose).importKind),
      ExportNamedDeclaration: (node) => {
        checkSource(node, node.source as Loose | null, (node as Loose).exportKind);
        exportNodes.push(node);
      },
      ExportDefaultDeclaration: (node) => void exportNodes.push(node),
      ExportAllDeclaration: (node) => {
        checkSource(node, node.source as Loose, (node as Loose).exportKind);
        exportNodes.push(node);
      },
      TSExportAssignment: (node: Node) => void exportNodes.push(node),
      // Every name, wherever it stands (DAN-773).
      "Identifier, PrivateIdentifier, JSXIdentifier": checkName,
      Literal(node) {
        const literal = node as unknown as Loose;
        if (typeof literal.value === "string")
          checkText(node, literal.value, isDataElement(literal));
        // A regular expression: its source text and its group names (which may
        // be \u escapes) reach a key at run time (.source, .groups) (DAN-773).
        const pattern = (node as { regex?: { pattern: string } }).regex?.pattern;
        if (pattern !== undefined)
          checkText(node, `${pattern}\0${decodeUnicodeEscapes(pattern)}`, false);
      },
      // The cooked text and the source text (String.raw) of a template piece.
      TemplateElement(node) {
        checkText(node, `${node.value.cooked ?? ""}\0${node.value.raw}`, false);
      },
    };
  },
};
