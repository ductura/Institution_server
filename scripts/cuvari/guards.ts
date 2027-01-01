// The one list of guards: checks that fail because of somebody else's file, not the
// file being changed. Add a new one here, next to its test in cuvari.test.ts.

export type Guard = {
  /** Shown in the report. */
  readonly name: string;
  /** Whose change makes it fail, in one sentence. */
  readonly why: string;
  /** "database" guards run only when the local database answers. */
  readonly needs: "nothing" | "database";
  readonly run:
    | { readonly kind: "vitest"; readonly project: string; readonly files: readonly string[] }
    /** `BASE` in the arguments becomes the full SHA of origin/main. */
    | { readonly kind: "node"; readonly args: readonly string[] }
    | { readonly kind: "open-prs" };
};

export const BASE = "<origin/main>";

export const GUARDS: readonly Guard[] = [
  {
    name: "popis ruta u testu odjave",
    why: "nova ruta s 401 ili nova tvornica u server/server.ts nije upisana u test odjave",
    needs: "nothing",
    run: { kind: "vitest", project: "unit", files: ["tests/unit/logout-routes.test.ts"] },
  },
  {
    name: "ugovor: popisi ruta i svježina",
    why: "nova ruta ili polje nije u popisu, primjeru ili generiranim datotekama",
    needs: "nothing",
    run: {
      kind: "vitest",
      project: "unit",
      files: [
        "server/contracts/contracts.test.ts",
        "server/contracts/request-key-coverage.test.ts",
        "server/contracts/openapi.test.ts",
        "server/contracts/vectors.test.ts",
        "server/contracts/work-identity.test.ts",
        "server/http/second-factor-gate.test.ts",
        "server/database/work-ref/ports.test.ts",
        "packages/test-fakes/dev-server/coverage.test.ts",
        "tests/contracts/contract-only.test.ts",
        "tests/contracts/ops-events-step-8.test.ts",
      ],
    },
  },
  {
    name: "ugovor: verzija i lomovi",
    why: "main je u međuvremenu dobio istu ili višu verziju ugovora",
    needs: "nothing",
    run: { kind: "node", args: ["node_modules/tsx/dist/cli.mjs", "scripts/check-breaking.ts"] },
  },
  {
    name: "sažeci izvoza",
    why: "drugi PR mijenja bajtove izvoza čiji su sažeci zapisani u testu",
    needs: "nothing",
    run: {
      kind: "vitest",
      project: "unit",
      files: ["tests/unit/lekta/print-version-exports.test.ts"],
    },
  },
  {
    name: "migracije: redoslijed i jedinstvenost prema mainu",
    why: "main je u međuvremenu dobio migraciju s istim ili višim brojem",
    needs: "nothing",
    run: { kind: "node", args: ["scripts/db/migrations-ledger.ts", "--base", BASE] },
  },
  {
    name: "migracije: brojevi u otvorenim PR-ovima",
    why: "drugi otvoreni PR nosi drugu migraciju s istim brojem",
    needs: "nothing",
    run: { kind: "open-prs" },
  },
  {
    name: "odjava nad pravom bazom (T5)",
    why: "ruta je u popisu, ali stari kolačić nakon odjave ne dobiva 401",
    needs: "database",
    run: {
      kind: "vitest",
      project: "database",
      files: ["tests/db/logout-old-cookie.integration.test.ts"],
    },
  },
];
