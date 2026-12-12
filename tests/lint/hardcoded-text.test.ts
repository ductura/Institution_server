import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import tseslint from "typescript-eslint";
import { describe, expect, it } from "vitest";

import {
  BUILDER_NAMES,
  DECODER_ALLOWED,
  isExempt,
  localPlugin,
  repoPath,
  TEXT_EXEMPT,
  TEXT_TRANSITIONAL,
  textProblem,
} from "../../scripts/lint-rules/index.ts";

// S-1L.2 (DAN-780): server code writes no interface text. The rule reads only
// direct literals and forbids text builders whatever their arguments
// (orchestrator decision Ductus#87 c.6896146643; contract Ductus#1836
// c.6896182732). Fixtures are linted under virtual paths with the repository
// config. Literal cases are carried over from ductura/server#51.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const RULE = "local/no-hardcoded-text";
const eslint = new ESLint({
  cwd: ROOT,
  overrideConfigFile: path.join(ROOT, "eslint.config.ts"),
  flags: ["unstable_native_nodejs_ts_config"],
});
const AT = "server/domain/x.ts";

async function ids(code: string, file = AT): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: path.join(ROOT, file) });
  const fatal = (result?.messages ?? []).filter((m) => m.fatal);
  if (fatal.length > 0) throw new Error(`parse error: ${fatal[0]?.message ?? ""}`);
  return (result?.messages ?? []).filter((m) => m.ruleId === RULE).map((m) => m.messageId ?? "");
}

const passing: string[] = [
  // Keys, error codes, headers, wire values, SQL, URLs.
  'export const k = "auth.signIn";',
  'export const k = "gate.risk_invalid";',
  'export const c = { code: "NOT_FOUND", messageKey: "app.not_found" };',
  'export const h = { "content-type": "application/json; charset=utf-8" };',
  'export const s = ["radi", "ne_radi", "nije_ukljuceno"];',
  'export const s = "NIJE_PRONADENO";',
  'throw new Error("withActor: the transaction has ended");',
  "export const m = (k: string) => `server/${k}: missing index.ts`;",
  'export const q = "select u.id from users u where u.email = $1";',
  "export const q = \"SELECT CASE WHEN x THEN 'nije_konfigurirano' END\";",
  "export const u = (a: string, b: string) => `?prije=${a}&zapis=${b}`;",
  'export const u = "https://example.invalid/u/profile?q=a%20b";',
  'export const m = "Invalid character U+200B in token";',
  'export const l = "hr, en, da";',
  'export const d = "5f3c9a0e2b7d4c18";',
  // ASCII escapes, a backslash before u, a regex and a comment with letters.
  'export const t = "a\\tb\\u0041\\x41\\u{7e}";',
  "export const u = (n: number) => `\\\\u${n}`;",
  '// Prijava je obavezna, đ\nexport const r = /[\\u010d\\u0111]/u;\nexport const d = "d";',
  // String used plainly. Buffer builders are DAN-784 (c.6899577620).
  "export const s = (x: unknown) => String(x);",
  "export const s = (x: unknown) => new String(x);",
  "export const s = (xs: number[]) => xs.map((x) => String(x));",
  "export const s = (xs: number[]) => xs.map(String);",
  "export const p = String.prototype.trim;",
  // Buffer used plainly passes (review FAIL on #77: coverage kept from main).
  "export const b = Buffer.alloc(4);",
  "export const b = (x: Uint8Array) => Buffer.from(x).byteLength;",
  "export const b = (xs: Buffer[]) => Buffer.concat(xs);",
  "export const b = (x: Buffer): Buffer => x;",
  "export type B = typeof Buffer;",
  'export const d = (b: Uint8Array) => Buffer.from(b).toString("hex");',
  // DAN-793: a wrapper does not change an allowed use of String.
  "export const s = (x: unknown) => String!(x);",
  "export const s = (x: unknown) => (String as StringConstructor)(x);",
  "export const s = (xs: number[]) => xs.map(String!);",
  "export const p = (String.prototype as typeof String.prototype).trim;",
  // A schema library's String is not the global.
  "const Type = { String: () => 1 };\nexport const t = Type.String();",
  "export const raw = (x: { raw: string }) => x.raw;",
  // Adversarial review of the contract (w780b): ordinary code that must pass.
  'export const m = "unescaped quote in header";',
  "export const q = \"name like '%admin%'\";",
  'export const q = "?page=1&ordering=desc&filtering=on";',
  'export const h = "a &amp; b &lt; c";',
  "export const r = (x: Uint8Array) => new Response(x);",
  'import { fileURLToPath } from "node:url";\nexport const f = fileURLToPath;',
  'import * as util from "node:util";\nexport const f = util.inspect;',
  'import * as util from "node:util";\nexport const f = (util as typeof util).inspect;',
  'import type * as util from "node:util";\nexport type O = util.InspectOptions;',
  'import * as util from "node:util";\nexport type O = util.InspectOptions;',
  "export const t = (a: string, b: string) => `${a}: ${b}`;",
  "export const r = /^[a-z]+$/u;",
];

const failing: [messageId: string, code: string][] = [
  // (1) Letters, sentences, names, JSX text.
  ["letter", 'export const e = { error: "Nije pronađeno." };'],
  ["letter", 'export const e = "Šifra";'],
  ["letter", 'export const e = "Ｐrijava";'],
  ["letter", 'export const e = "c\\u030C";'],
  ["letter", 'export const e = "prona\\u0111eno";'],
  ["letter", "export const e = `prona\\u{111}eno`;"],
  ["sentence", 'export const e = "Prijava je obavezna.";'],
  ["sentence", 'export const e = "PRIJAVA JE OBAVEZNA";'],
  ["sentence", 'export const e = "Prijava_je_obavezna";'],
  ["sentence", 'export const e = "prijava-je-obavezna";'],
  ["sentence", 'export const e = "Prijava\\u200Bje\\u200Bobavezna";'],
  ["sentence", 'export const e = "Prijava \\u24D9e obavezna.";'],
  ["sentence", 'export const e = "Dokument ne postoji.";'],
  ["sentence", 'export const e = "Unesite ime i lozinku.";'],
  ["sentence", 'export const e = { "Prijava je obavezna": 1 };'],
  ["sentence", 'type T = "Nemate pristup ovom dokumentu.";\nexport const t = "x" as T;'],
  ["sentence", "export const e = `Prijava je obavezna`;"],
  ["sentence", "export const e = (n: number) => `Rad ${n} je predan.`;"],
  ["sentence", "export const e = String.raw`Prijava je obavezna`;"],
  ["letter", "export const o = { nijePronađeno: 0 };"],
  ["letter", "export function pronađeno(): void {}"],
  ["letter", "export class K {\n  #pronađeno = 1;\n}"],
  // (2) Escapes that give a non-ASCII character, in strings and templates.
  ["builder", 'export const e = "\\u00e9";'],
  ["builder", 'export const e = "\\xe9";'],
  ["builder", 'export const e = "\\u{1F600}";'],
  ["builder", "export const e = `\\u00e9`;"],
  ["builder", "export const e = (n: number) => `${n}\\xe9`;"],
  // (2) fromCharCode and fromCodePoint, directly, by alias and computed member.
  ["builder", "export const e = String.fromCharCode(0x111);"],
  ["builder", "export const e = String.fromCodePoint(0x111);"],
  ["builder", 'export const e = String["fromCharCode"](0x111);'],
  ["builder", "export const e = String[`fromCodePoint`](0x111);"],
  ["builder", "export const e = (k: 'raw') => String[k];"],
  ["value", "const S = String;\nexport const e = S.fromCharCode(0x111);"],
  ["builder", "const S = String;\nexport const e = S.fromCharCode(0x111);"],
  ["builder", 'const k = "fromCharCode";\nexport const e = 1;\nexport { k };'],
  ["builder", 'export const e = Reflect.get(String, "fromCharCode")(0x111);'],
  ["builder", "const { fromCharCode } = String;\nexport const e = fromCharCode(0x111);"],
  ["value", "const { fromCodePoint: f } = String;\nexport const e = f(0x111);"],
  ["value", "export const e = globalThis.String.fromCharCode(0x111);"],
  ["value", 'export const e = globalThis["String"];'],
  ["builder", "export const e = String.fromCharCode.apply(null, [0x111]);"],
  ["value", "export const s = [String][0];"],
  // Review FAIL c.6900113231: String as a callback or as thisArg.
  ["value", "export const s = (xs: number[]) => xs.map((x) => x, String);"],
  [
    "value",
    "export const e = [0].map(function (this: StringConstructor) {\n  return this;\n}, String)[0];",
  ],
  ["value", "declare global {\n  var String: StringConstructor;\n}\nexport const s = String;"],
  // (2) String.raw.
  ["builder", "export const e = String.raw`a`;"],
  ["builder", "const { raw } = { raw: String.raw };\nexport const e = raw;"],
  // (2) Decoders.
  ["builder", 'export const e = atob("xIxhag==");'],
  ["builder", 'export const e = globalThis.atob("xIxhag==");'],
  ["builder", "export const e = (b: Uint8Array) => new TextDecoder().decode(b);"],
  ["builder", 'import { TextDecoder as D } from "node:util";\nexport const d = new D();'],
  ["builder", 'import * as u from "node:util";\nexport const d = new u.TextDecoder();'],
  ["builder", 'export const e = decodeURIComponent("Prona%C4%91eno");'],
  ["builder", "export const e = (x: string) => decodeURIComponent(x);"],
  ["builder", "export const e = (x: string) => decodeURI(x);"],
  ["builder", "export const e = (x: string) => unescape(x);"],
  ["builder", 'export const e = Reflect.get(globalThis, "atob");'],
  // Adversarial review of the contract (w780b): static forms it found.
  // Encoded forms (escapes as text, %, entities, data:, punycode) are DAN-784.
  ["letter", "export const e = /čekaj/u.source;"],
  ["letter", "export const r = /[čćžšđ]/u;"],
  ["sentence", "export const e = /Molimo pokusajte ponovno/u.source;"],
  ["value", 'export const e = Reflect.get(String, "x");'],
  ["value", "export const e = ((f: unknown) => f)(String);"],
  ["builder", "export const e = Reflect.get(String.prototype, 1);"],
  ["builder", "export const e = new TextDecoderStream();"],
  ["builder", "export const e = new Response(new Uint8Array([196, 141])).text();"],
  ["builder", "export const e = new Blob([new Uint8Array([196, 141])]).text();"],
  ["value", 'import util from "node:util";\nexport const e = Object.values(util);'],
  ["value", 'import * as u from "node:url";\nexport const e = Reflect.get(u, "x");'],
  ["builder", 'import { domainToUnicode } from "node:url";\nexport const e = domainToUnicode;'],
  ["builder", 'export const e = new Intl.DisplayNames(["hr"], { type: "language" });'],
  ["builder", 'export const e = new Date(0).toLocaleDateString("hr-HR");'],
  ["sentence", "export const e = (x: string) => `Molimo ${x} pokusajte ${x} ponovno`;"],
  // DAN-793: every TypeScript wrapper, nested, around String, a member key,
  // globalThis, a byte holder and a namespace import.
  ["builder", "export const e = (String as StringConstructor).fromCharCode(0x111);"],
  ["builder", "export const e = String!.fromCodePoint(0x111);"],
  ["builder", "export const e = (<StringConstructor>String).raw`a`;"],
  ["builder", "export const e = ((String satisfies object)! as typeof String).raw`a`;"],
  ["builder", 'export const e = String["fromCharCode" as const](0x111);'],
  ["builder", "export const e = (k: 'raw') => (String as StringConstructor)[k];"],
  ["builder", "export const e = (String.prototype as object)!;"],
  ["value", "export const e = (globalThis as typeof globalThis).String;"],
  ["value", 'export const e = globalThis!["String"];'],
  ["builder", "export const e = new Response(new Uint8Array([196, 141]) as BodyInit).text();"],
  ["builder", "export const e = new (Blob as typeof Blob)([new Uint8Array([196, 141])]).text();"],
  ["value", 'import util from "node:util";\nexport const e = Object.values(util!);'],
  // (3) Server code may not import a test or a fixture.
  ["exempt", 'import { CANARY } from "../log/invented.fixture.ts";\nexport const c = CANARY;'],
  ["exempt", 'export { x } from "./y.test.ts";'],
];

describe("local/no-hardcoded-text", () => {
  it.each(passing)("passes %s", async (code) => {
    expect(await ids(code)).toEqual([]);
  });

  it.each(failing)("reports %s in %s", async (messageId, code) => {
    expect(await ids(code)).toContain(messageId);
  });

  it("reports JSX text and a JSX attribute", async () => {
    const only = new ESLint({
      cwd: ROOT,
      overrideConfigFile: true,
      overrideConfig: [
        {
          files: ["**/*.tsx"],
          languageOptions: {
            parser: tseslint.parser,
            parserOptions: { ecmaFeatures: { jsx: true } },
          },
          plugins: { local: localPlugin },
          rules: { [RULE]: "error" },
        },
      ],
    });
    const lint = async (code: string): Promise<string[]> => {
      const [r] = await only.lintText(code, { filePath: path.join(ROOT, "server/domain/x.tsx") });
      return (r?.messages ?? []).map((m) => m.messageId ?? m.message);
    };
    expect(await lint("export const v = <p>Prijava je obavezna.</p>;")).toEqual(["sentence"]);
    expect(await lint("export const v = <p>Šifra</p>;")).toEqual(["letter"]);
    expect(await lint('export const v = <p title="Nije pronađeno">x</p>;')).toEqual(["letter"]);
    expect(await lint("export const v = <p>{x}</p>;")).toEqual([]);
  });
});

describe("DECODER_ALLOWED", () => {
  // Orchestrator decision Ductus#2028 c.7030643662: Croatian collation and the
  // private-use sentinel of the Ductus copy.
  it("allows Intl only as Intl.Collator, and String.fromCodePoint only where listed", async () => {
    const collating = "server/institution/teacher-roles.ts";
    expect(DECODER_ALLOWED[collating]).toEqual(["Intl"]);
    expect(await ids('export const c = new Intl.Collator("hr");', collating)).toEqual([]);
    for (const code of [
      'export const d = new Intl.DateTimeFormat("hr").format(new Date(0));',
      "export const n = (x: number) => x.toLocaleString();",
      "export const i = Intl;",
      'export const c = String.fromCodePoint(0xe000) + new Intl.Collator("hr").compare("a", "b");',
    ])
      expect(await ids(code, collating), code).toContain("builder");
    const sentinel = "server/domain/collaboration/revision-input.ts";
    expect(DECODER_ALLOWED[sentinel]).toEqual(["fromCodePoint"]);
    expect(await ids("export const s = String.fromCodePoint(0xe000);", sentinel)).toEqual([]);
    for (const code of [
      'export const s = String.fromCodePoint("x" as unknown as number);',
      "export const s = String.fromCharCode(0x41);",
      "export const s = String.raw`a`;",
      'export const c = new Intl.Collator("hr");',
    ])
      expect(await ids(code, sentinel), code).toContain("builder");
  });

  // Owner decision O1 (11 Dec 2026, Institution_server#1502): one narrow exception for the LaTeX
  // accent table of the BibTeX importer, numeric code points through String.fromCodePoint only.
  it("allows String.fromCodePoint in the LaTeX table of the bibliography importer only", async () => {
    const table = "server/domain/bibliography-import/latex.ts";
    expect(DECODER_ALLOWED[table]).toEqual(["fromCodePoint"]);
    for (const code of [
      "export const s = String.fromCodePoint(0x030c);",
      "const T: Record<string, number> = { v: 0x030c };\nexport const s = (k: string) => String.fromCodePoint(T[k] ?? 0x20);",
    ])
      expect(await ids(code, table), code).toEqual([]);
    for (const code of [
      'export const s = String.fromCodePoint("x" as unknown as number);',
      "export const s = String.fromCharCode(0x10d);",
      "export const s = String.raw`a`;",
      'export const s = JSON.parse(\'"\\\\u010d"\');\nexport const t = "\\u010d";',
      "export const d = new TextDecoder().decode(new Uint8Array([0xc4, 0x8d]));",
      "export const s = atob('xI0=');",
      "export const s = decodeURIComponent(x);",
      'export const s = "č";',
    ])
      expect((await ids(code, table)).length, code).toBeGreaterThan(0);
    // Every other file of the importer, and the other builders, stay under the rule.
    for (const other of [
      "server/domain/bibliography-import/text.ts",
      "server/domain/bibliography-import/bibtex.ts",
      "server/domain/bibliography-import/csl.ts",
      "server/domain/bibliography-import/ris.ts",
    ]) {
      expect(DECODER_ALLOWED[other], other).toBeUndefined();
      expect(await ids("export const s = String.fromCodePoint(0x030c);", other), other).toContain(
        "builder",
      );
    }
  });

  it("allows a listed decoder on input, never on a literal", async () => {
    const file = "server/contracts/work-id.ts";
    expect(DECODER_ALLOWED[file]).toEqual(["decodeURIComponent"]);
    expect(await ids("export const e = (x: string) => decodeURIComponent(x);", file)).toEqual([]);
    expect(await ids('export const e = decodeURIComponent("%C4%91");', file)).toContain("builder");
    expect(await ids("export const e = decodeURIComponent(`a`);", file)).toContain("builder");
    // Review FAIL c.6900113231: a literal under a TypeScript wrapper or an operator.
    for (const code of [
      'export const e = decodeURIComponent("%C4%91" as const);',
      'export const e = decodeURIComponent("%C4%91" satisfies string);',
      'export const e = decodeURIComponent(("%C4%91"));',
      'export const e = decodeURIComponent((0, "%C4%91"));',
      'export const e = (b: boolean) => decodeURIComponent(b ? "%C4%91" : "x");',
      'export const e = (x?: string) => decodeURIComponent(x ?? "%C4%91");',
      'export const e = decodeURIComponent("%C4" + "%91");',
      // Review FAIL c.6900338168: a wrapped callee, a template with text.
      'export const e = decodeURIComponent!("%C4%91");',
      'export const e = (decodeURIComponent as (s: string) => string)("%C4%91");',
      "export const e = decodeURIComponent(`%C4%91`);",
    ])
      expect(await ids(code, file), code).toContain("builder");
    // Input with an empty fallback or a literal inside a call is still input.
    for (const code of [
      "export const e = (x: string) => decodeURIComponent!(x);",
      "export const e = (x: unknown) => (decodeURIComponent as (s: string) => string)(x as string);",
      "export const e = (x: string) => decodeURIComponent(`${x}` as string);",
      "export const e = (x: string) => decodeURIComponent?.(x);",
      "export const e = (x: string, y: string) => decodeURIComponent(`${x}${y}`);",
      "export const e = (x: string) => decodeURIComponent.call(null, x);",
    ])
      expect(await ids(code, file), code).toEqual([]);
    expect(
      await ids('export const e = (x?: string) => decodeURIComponent(x ?? "");', file),
    ).toEqual([]);
    // Review FAIL c.6900338168: a template of input only, an empty template.
    for (const code of [
      "export const e = (x: string) => decodeURIComponent(`${x}`);",
      "export const e = decodeURIComponent(``);",
    ])
      expect(await ids(code, file), code).toEqual([]);
    expect(
      await ids(
        'export const e = (x: string) => decodeURIComponent(x.replaceAll("+", " "));',
        file,
      ),
    ).toEqual([]);
    // DAN-793: one wrapper each on the callee and on the argument, and nested.
    for (const code of [
      'export const e = (decodeURIComponent satisfies (s: string) => string)("%C4%91");',
      'export const e = (<(s: string) => string>decodeURIComponent)("%C4%91");',
      'export const e = (decodeURIComponent<never>)("%C4%91");',
      'export const e = decodeURIComponent?.("%C4%91");',
      'export const e = ((decodeURIComponent! as typeof decodeURIComponent)!)("%C4%91");',
      'export const e = globalThis.decodeURIComponent!("%C4%91");',
      'export const e = decodeURIComponent("%C4%91"!);',
      'export const e = decodeURIComponent(<string>"%C4%91");',
      'export const e = decodeURIComponent((("%C4%91" as string)! satisfies string));',
      "export const e = decodeURIComponent(`%C4${1}` as string);",
      // Adversarial review (DAN-793): a literal inside a template expression.
      'export const e = decodeURIComponent(`${"%C4%91"}`);',
      'export const e = decodeURIComponent?.(`${`${"%C4%91" as string}`}`!);',
      "export const e = decodeURIComponent(/%C4%91/ as unknown as string);",
      "export const e = new ((TextDecoder as typeof TextDecoder)!)().decode(new Uint8Array([1]));",
    ])
      expect(await ids(code, file), code).toContain("builder");
    // Only the listed name: another decoder in the same file fails.
    expect(await ids("export const e = (x: string) => atob(x);", file)).toContain("builder");
    expect(await ids("export const e = String.fromCharCode(1);", file)).toContain("builder");
  });

  it("lists files that exist and use each listed builder", () => {
    for (const [file, names] of Object.entries(DECODER_ALLOWED)) {
      const source = readFileSync(path.join(ROOT, file), "utf8");
      for (const name of names) {
        expect(BUILDER_NAMES.includes(name), name).toBe(true);
        expect(source.includes(name), `${file}: ${name}`).toBe(true);
      }
    }
  });
});

describe("textProblem", () => {
  it("tells a sentence without diacritics from a technical string", () => {
    expect(textProblem("Dokument ne postoji.")).toBe("sentence");
    expect(textProblem("Metoda nije podrzana")).toBe("sentence");
    expect(textProblem("Content-Type")).toBeNull();
    expect(textProblem("RISK_BELOW_FLOOR")).toBeNull();
    expect(textProblem("statusPage.states.notWorking")).toBeNull();
    expect(textProblem("je")).toBeNull();
  });
});

// DAN-851-2a1 (Ductus#1836 c.6939709307): a page path is a machine token,
// judged as a kebab token: a sentence only with three or more words and a
// strong one. A bracketed name is a word.
const PROBLEM_REPORT_ROUTES = [
  ...["/", "/kako-radi", "/nastavnik", "/nastavnik/brz-put", "/nastavnik/kolegiji"],
  ...["/nastavnik/mentorstva", "/nastavnik/rad/[id]", "/nastavnik/rad/[id]/reprodukcija"],
  "/nastavnik/zadatak/[assignmentId]/rad/[documentId]/jezik",
  ...["/nastavnik/zadatak/[assignmentId]/uredi", "/nastavnik/zadatak/novi", "/prijava", "/rad"],
  ...["/rad/[assignmentId]/dnevnik-pristupa", "/rad/[assignmentId]/predaja"],
  ...["/rad/[assignmentId]/reprodukcija", "/stanje", "/upis", "/upis/kolegij/[courseId]"],
  ...["/ustanova", "/ustanova/kolegiji", "/ustanova/korisnici", "/ustanova/pravila"],
  ...["/zadaci", "/zadaci/kolegiji", "/zadaci/radovi", "/zadatak/[id]"],
];

describe("a page path", () => {
  it("stays a sentence with three words and a strong one, or when it is no path", () => {
    for (const text of [
      ...["/nema-vise-prijava", "/ovaj/rad/je", "/x/je/se"],
      ...["/[kako]/[je]/[nije]", "/rad/[kako]/je"],
      ...["/Kako radi", "/kako radi", "/kako-radi.", "/kako-radi/"],
      ...["/kako-radi?x=1", "/kako-radi#a", "//kako-radi", "/kako--radi", "/[kako] radi"],
      ...["/kako-radi\u200B", "/kako\u00A0radi", "/kako\tradi"],
    ])
      expect([text, textProblem(text)]).toEqual([text, "sentence"]);
    expect(textProblem("/kak\u00F3-radi")).toBe("letter");
  });

  it("is no sentence with two words or no strong one", () => {
    expect(PROBLEM_REPORT_ROUTES).toHaveLength(27);
    for (const text of [
      ...["/kako-radi", "/je-se", "/ka\u200Bko-radi", "/", "/rad/[assignmentId]/predaja"],
      ...PROBLEM_REPORT_ROUTES,
    ])
      expect([text, textProblem(text)]).toEqual([text, null]);
  });

  it("is judged so by the rule over source", async () => {
    expect(await ids('export const r = ["/kako-radi"];', "server/x.ts")).toEqual([]);
    expect(await ids('export const r = "/ovaj/rad/je";', "server/x.ts")).toContain("sentence");
  });
});

describe("paths", () => {
  it("are the same on Windows and on posix", () => {
    expect(repoPath("/repo", "/repo/server/log/leak.ts")).toBe("server/log/leak.ts");
    expect(repoPath("C:\\repo", "C:\\repo\\server\\log\\leak.ts")).toBe("server/log/leak.ts");
    expect(repoPath("c:\\Repo", "C:\\repo\\server\\log\\leak.ts")).toBe("server/log/leak.ts");
  });

  it("exempt only tests and the listed fixtures, which exist", () => {
    expect(TEXT_EXEMPT[0]).toBe("server/**/*.test.ts");
    for (const fixture of TEXT_EXEMPT.slice(1)) {
      expect(fixture).toMatch(/\.fixture\.ts$/u);
      expect(existsSync(path.join(ROOT, fixture)), fixture).toBe(true);
    }
    expect(isExempt("server/app.test.ts")).toBe(true);
    expect(isExempt("server/log/invented.fixture.ts")).toBe(true);
    for (const f of [
      "server/app.spec.ts",
      "server/app.test.ts.ts",
      "server/test.ts",
      "server/test-server/index.ts",
      "server/log/other.fixture.ts",
      "test-support/app.test.ts",
    ])
      expect(isExempt(f), f).toBe(false);
  });

  it("lint-ignored folders hold no tracked file under server/", () => {
    const tracked = execFileSync("git", ["ls-files", "server"], { cwd: ROOT, encoding: "utf8" });
    expect(
      tracked.split("\n").filter((f) => /(?:^|\/)(?:dist|coverage|node_modules)\//u.test(f)),
    ).toEqual([]);
  });
});

describe("repository config", () => {
  async function ruleOn(file: string): Promise<boolean> {
    const config = (await eslint.calculateConfigForFile(path.join(ROOT, file))) as {
      rules?: Record<string, unknown>;
    };
    const entry = config.rules?.[RULE];
    return Array.isArray(entry) ? entry[0] === 2 : entry === 2;
  }

  it("reads every server file but tests and fixtures", async () => {
    const read = ["server/access.ts", "server/app.spec.ts", "server/test-server/index.ts"];
    // DAN-782: the transitional server is read like any other file.
    for (const f of [...read, "server/app.ts", "server/index.ts"])
      expect(await ruleOn(f), f).toBe(true);
    for (const f of ["server/app.test.ts", "server/log/invented.fixture.ts"])
      expect(await ruleOn(f), f).toBe(false);
  });

  it("keeps the transitional list closed (DAN-782; Ductus#2028 c.7030643662)", () => {
    expect(TEXT_TRANSITIONAL).toEqual([
      "server/domain/text/compare-hr.ts",
      "server/external/storage/editor/schema.ts",
    ]);
  });

  // A file on the transitional list must still hold text, so an entry leaves
  // the list once its text has moved.
  it("keeps every file on the transitional list still needed", async () => {
    const only = new ESLint({
      cwd: ROOT,
      overrideConfigFile: true,
      overrideConfig: [
        {
          files: ["**/*.ts"],
          languageOptions: { parser: tseslint.parser },
          plugins: { local: localPlugin },
          rules: { [RULE]: "error" },
        },
      ],
    });
    for (const file of TEXT_TRANSITIONAL) {
      const [result] = await only.lintFiles([path.join(ROOT, file)]);
      expect(result?.messages.length ?? 0, file).toBeGreaterThan(0);
    }
  });

  // DAN-1537: server/app.ts is gone; the entry point server/server.ts takes its place.
  it("finds no text in server/server.ts, whose errors are keys (DAN-782)", async () => {
    const [result] = await eslint.lintFiles([path.join(ROOT, "server/server.ts")]);
    const own = (result?.messages ?? []).filter((m) => m.ruleId === RULE || m.fatal);
    expect(own.map((m) => m.message)).toEqual([]);
  });

  // Negative: the old text put into server/server.ts is caught now that the
  // file is read. Each piece is read on its own (no `+`, `.join` or constant
  // resolution, c.6896146643), so a joined case is caught by its own letter.
  it.each([
    ['write(res, 404, { error: "Nije pronađeno." });', "letter"],
    ['write(res, 404, { error: "Nije " + "pronađeno." });', "letter"],
    ["write(res, 404, { error: `Nije ${x} pronađeno.` });", "letter"],
    ['write(res, 405, { error: "Metoda nije podr" + "\\u017eana." });', "builder"],
    ['write(res, 401, { error: "Prijava je obavezna" });', "sentence"],
  ])("reports text put into server/server.ts: %s", async (line, messageId) => {
    const source = readFileSync(path.join(ROOT, "server/server.ts"), "utf8");
    const code = `${source}\ndeclare const x: string;\n${line}\n`;
    expect(await ids(code, "server/server.ts")).toContain(messageId);
  });
});
