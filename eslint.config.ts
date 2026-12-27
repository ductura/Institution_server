import type { Linter } from "eslint";
import { defineConfig } from "eslint/config";
import prettierOff from "eslint-config-prettier";
import tseslint from "typescript-eslint";
import {
  COPIED_LINT_TRANSITIONAL,
  databaseBoundaryPlugin,
  localPlugin,
  PG_SPECIFIER,
  TEXT_EXEMPT,
  TEXT_TRANSITIONAL,
} from "./scripts/lint-rules/index.ts";
import { PENDING_TESTS } from "./scripts/pending-tests/index.ts";

// Lint covers the whole repository. Ignored are tool output and the copied
// Ductus files of PENDING_TESTS, which wait for their task outside tsc and
// vitest as well (scripts/pending-tests: nothing else may import them); there
// is no per-folder exception list. Copied files that still break a structural
// rule are listed by file and rule in COPIED_LINT_TRANSITIONAL, a list that
// only shrinks (tests/lint/copied-transitional.test.ts). Inline
// directives are off: an `eslint-disable` comment cannot switch a rule off,
// and `pnpm lint` fails on the warning it leaves (--max-warnings 0), so
// nothing is silenced quietly.
// Property names an external protocol fixes on the wire. A closed list of exact
// names, each with its standard; it is not a folder exception and covers only
// properties, never variables, functions or types.
const WIRE_NAMES = [
  "logout_token", // OpenID Connect Back-Channel Logout 1.0, section 2.5
  // The revision-request answer of Ductus 078c780 (src/server/collaboration/
  // revision-requests.ts), which keeps the column names of the RPCs on the
  // wire; contract collaboration.revision-requests.post (DAN-803).
  ...["request_id", "row_seq", "request_state", "request_version", "request_row_seq"],
  ...["requested_revision", "opened_is_own", "opened_window", "response_kind"],
  ...["response_explanation", "response_revision", "response_is_own", "response_window"],
  ...["closed_as", "closed_is_own", "closed_window", "accepted_revision", "accepted_range_hash"],
  // SRV-8D: the due date of a revision request, the column of the same RPCs.
  "due_at",
  // The seats per role of an institution instance, keys on the wire of the
  // provisioning contract (Ductus#2028 c.6993786629 §2).
  "network_engineer",
  "institution_admin",
  // OAuth 2.0 (RFC 6749): authorization request, token request and response, errors.
  "client_id",
  "client_secret",
  "redirect_uri",
  "response_type",
  "grant_type",
  "access_token",
  "error_description",
  "code_challenge", // RFC 7636 (PKCE), section 4.3
  "code_challenge_method", // RFC 7636 (PKCE), section 4.3
  "code_verifier", // RFC 7636 (PKCE), section 4.5
  "id_token", // OpenID Connect Core 1.0, section 3.1.3.3
  "login_hint", // OpenID Connect Core 1.0, section 3.1.2.1; LTI 1.3 third-party login
  "target_link_uri", // IMS Security Framework 1.0, section 5.1.1.1 (LTI13-SRV)
  "lti_message_hint", // IMS LTI Core 1.3, section 4.1.1 (LTI13-SRV)
  "lti_deployment_id", // IMS LTI Core 1.3, section 4.1.1 (LTI13-SRV)
  "given_name", // OpenID Connect Core 1.0, section 5.1 (standard claims)
  "family_name", // OpenID Connect Core 1.0, section 5.1 (standard claims)
  "max_age", // OpenID Connect Core 1.0, section 3.1.2.1 (authentication request)
  "auth_time", // OpenID Connect Core 1.0, section 2 (ID token claim)
  // OpenID Connect Dynamic Client Registration 1.0, section 2 (client metadata).
  "redirect_uris",
  "token_endpoint_auth_method",
  "post_logout_redirect_uris", // OpenID Connect RP-Initiated Logout 1.0, section 3.1
  "backchannel_logout_uri", // OpenID Connect Back-Channel Logout 1.0, section 2.2
  "backchannel_logout_session_required", // OpenID Connect Back-Channel Logout 1.0, section 2.2
  // S-0.18 (DAN-731), the login core ported from Ductus src/server/auth and its test provider.
  "token_type", // RFC 6749, section 5.1
  "expires_in", // RFC 6749, section 5.1
  "key_ops", // RFC 7517 (JWK), section 4.3
  "id_token_signed_response_alg", // OpenID Connect Dynamic Client Registration 1.0, section 2
  "post_logout_redirect_uri", // OpenID Connect RP-Initiated Logout 1.0, section 2
  "end_session_endpoint", // OpenID Connect RP-Initiated Logout 1.0, section 2.1
  // OpenID Connect Discovery 1.0, section 3 (provider metadata).
  "authorization_endpoint",
  "token_endpoint",
  "userinfo_endpoint",
  "jwks_uri",
  "response_types_supported",
  "subject_types_supported",
  "id_token_signing_alg_values_supported",
  "code_challenge_methods_supported", // RFC 8414, section 2
  // JWS algorithm names as keys of the pinned-algorithm table (RFC 7518 section 3.1; EdDSA RFC 8037).
  "RS256",
  "PS256",
  "ES256",
  "EdDSA",
  // ED-D-SVRHE-SRV: the AI purpose literature_search as a key of aiPurposeReasons on the wire.
  "literature_search",
];
// Names fixed outside this repository that are not wire names: process
// environment variables, the oidc-provider configuration keys (Configuration
// "ttl") and one PostgreSQL connection parameter. A closed list of exact names,
// only for properties.
// "application_name" is the node-postgres client option named after the
// PostgreSQL connection parameter (libpq, "Parameter Key Words").
const FIXED_NAMES = ["NODE_ENV", "PORT", "IdToken", "AccessToken", "application_name"];
// Process environment variables of the local database scripts (S-0.14,
// scripts/db/native-db.ts and its tests): the DUCTUS_* names come from Ductus,
// the others are the libpq, psql and dbmate variables those scripts strip or
// set. A closed list of exact names, only for properties.
const ENV_NAMES = [
  "OPERATOR_ALLOWED_NETWORKS",
  "DUCTUS_NATIVE_PGHOST",
  "DUCTUS_NATIVE_PGPORT",
  "DUCTUS_NATIVE_PGSOCKET",
  "DUCTUS_NATIVE_PGUSER",
  "DUCTUS_NATIVE_PGDATABASE",
  "DUCTUS_NATIVE_PGPASSWORD",
  "DUCTUS_AUTH_LOCAL_PASSWORD",
  "DUCTUS_WORKER_LOCAL_PASSWORD",
  "PGHOST",
  "PGPASSWORD",
  "PGPASSFILE",
  "PSQLRC",
  "DBMATE_URL",
  "DATABASE_URL",
  "PATH",
  // The login of the web process and the startup check (S-0.17,
  // server/config, server/database), and a variable that check must not ask for.
  "APP_DATABASE_URL",
  // The login of the worker process (F4-PM2-R01B, server/http/worker-composition.ts) and its tests.
  "WORKER_DATABASE_URL",
  "DUCTUS_AUTH_PROVIDER",
  "DUCTUS_ANALYSIS_LOCAL",
  // The local PDF renderer origin (Gotenberg on loopback), passed by pnpm lokalno (LOK-SRV-PDF-ORIGIN).
  "DUCTURA_PDF_RENDERER_ORIGIN",
  // Dictation in our own network (DIKTAT-GOVOR-SRV, server/dictation/config.ts).
  "DUCTURA_DICTATION_ENABLED",
  "DUCTURA_DICTATION_ORIGIN",
  // The engine of the test databases, set per vitest project (S-1F-e, test-support/database).
  "DUCTURA_TEST_DATABASE",
  // The origin a state-changing request must carry (S-1B-b, server/config).
  "APP_ORIGIN",
  // The shared secret of the provisioning routes (Ductus#2028 c.6993786629 §2).
  "DUCTURA_PROVISIONING_TOKEN",
  // The operator sign-in for APS (ARH-S7c): the exchange token and the APS address.
  "DUCTURA_OPERATOR_EXCHANGE_TOKEN",
  "DUCTURA_APS_OPERATOR_LOGIN_URL",
  // Login configuration (S-0.18, server/external/srce-auth/config.ts), names from Ductus.
  "OIDC_ISSUER",
  "OIDC_CLIENT_ID",
  "OIDC_CLIENT_SECRET",
  "OIDC_REDIRECT_URI",
  "OIDC_CLOCK_TOLERANCE_SECONDS",
  "OIDC_ID_TOKEN_ALG",
  // Where the entry point listens (S-1B-a, server/config).
  "PORT",
  "HOST",
  // The shutdown deadline (S-1B-c, DAN-778, server/config).
  "SHUTDOWN_GRACE_MS",
  // The metrics collector interval (S-1K.4-b, DAN-834-4b, server/settings).
  "METRICS_INTERVAL_MS",
  // The coarse bound on typed ranges (ED-NEMOGUC-UNOS-SRV, D-316, server/settings/origin-typed-bound.ts).
  "ORIGIN_TYPED_BOUND",
  "ORIGIN_TYPED_RESERVE",
  // Whether ranges of origin may belong to notes (ED-POB-37, server/settings/origin-segment-notes.ts).
  "ORIGIN_SEGMENT_NOTES",
  // The test mode of the server (S-1H.7, DAN-938-1, server/settings).
  "DUCTURA_MODE",
  // The staging deployment (STG-PRIJAVA, Ductus#2055, server/settings).
  "DUCTURA_DEPLOYMENT",
  // The KMS signer's configuration (DAN-963, server/settings/kms.ts).
  "DUCTUS_KMS_PROVIDER",
  "DUCTUS_KMS_KEY_ID",
  "DUCTUS_KMS_REGION",
  // The VS-1 stack (DAN-759, scripts/stack): its ports and the home of a child.
  "VS1_POSTGRES_PORT",
  "VS1_SERVER_PORT",
  "VS1_OIDC_PORT",
  "VS1_STACK_DIR",
  "HOME",
  // The local S3 of the stack (DAN-817, scripts/stack/local-s3.ts) and the
  // storage variables the server reads (server/external/storage).
  "VS1_S3_PORT",
  "VS1_S3_ROOT",
  "DUCTUS_DEV_SIGNING_KEY_FILE",
  "VS1_S3_BUCKET",
  "VS1_S3_REGION",
  "EVIDENCE_STORAGE_DOMAINS",
  "EVIDENCE_S3_VS1_KEY_ID",
  "EVIDENCE_S3_VS1_SECRET",
  // What the stack hands the fake OIDC provider (DAN-787), names from
  // packages/test-fakes/oidc/server.ts.
  "ISSUER",
  "REDIRECT_URI",
  "POST_LOGOUT_REDIRECT_URI",
  "BACKCHANNEL_LOGOUT_URI",
  // `pnpm lokalno` (Ductus#2028, scripts/lokalno): the login of the login
  // callback (server/database), the provisioning token of contract §2 and the
  // simulator's named accounts (packages/test-fakes/oidc).
  "AUTH_DATABASE_URL",
  "DUCTURA_PROVISIONING_TOKEN",
  "FAKE_OIDC_ACCOUNTS_FILE",
  // The local test TOTP key of `pnpm lokalno` (LOK-SRV-TOTP-KLJUC, server/session/totp.ts).
  "DUCTURA_TOTP_KEY",
  // LTI13-SRV: the LTI 1.3 tool's registrations and key (server/http/lti13/config.ts).
  "DUCTURA_LTI13_PLATFORMS",
  "DUCTURA_LTI13_TOOL_KEY",
  "DUCTURA_LTI13_TOOL_KEY_ID",
  // `pnpm stog:gore` (INT-01, scripts/lokalno/stog-config.ts): its settings and
  // what the Next.js front reads.
  "STOG_FRONT_DIR",
  "STOG_FRONT_PORT",
  "STOG_BAZA",
  "INSTITUTION_SERVER_URL",
  "NEXT_PUBLIC_API_BASE",
  "NEXT_TELEMETRY_DISABLED",
];
// Result columns of PostgreSQL rows that the migration tests in tests/db read
// and compare as they come from pg: column names of db/main/migrations (ported
// verbatim, D-91) and one alias of a test query (app_can_select). The tests are
// ported from Ductus with the same assertions (S-0.13, DAN-726), so the rows
// keep their snake_case keys. A closed list of exact names, for properties and
// for a destructured binding of such a property, never other names.
const COLUMN_NAMES = [
  "academic_year",
  "accepts_evidence",
  "ai_policy",
  "ai_purposes",
  "app_can_select",
  "confirmed_at",
  "content_hash",
  "course_id",
  "course_name",
  "created_at",
  "current_version",
  "document_id",
  "event_key",
  "evidence_profile",
  "expires_at",
  "for_review",
  "group_id",
  "group_name",
  "import_allowed",
  "institution_id",
  "last_seen_at",
  "published_at",
  "published_by",
  "recipient_id",
  "revoked_at",
  "student_id",
  "target_id",
  "updated_at",
  "version_no",
  "work_type",
];
// S-0.17 (DAN-730): names that only server/database and its database tests
// (tests/db) may use, the one place where snake_case meets the code
// (docs/CODE_STYLE.md, rule 9). The code and tests are ported from Ductus
// src/server/db and tests/integration with the same assertions. A closed list
// of exact names, for properties and destructured bindings, in those two
// folders only.
const DATABASE_NAMES = [
  // node-postgres pool options (appPoolConfig); the last two are also
  // PostgreSQL connection parameters and settings read back in a test.
  "query_timeout",
  "statement_timeout",
  "idle_in_transaction_session_timeout",
  // Result columns and aliases of the statements and of their tests.
  "advisory_locks",
  "app_role",
  "has_password",
  "same_tx",
  "server_version",
  "token_set",
  "user_id",
  // Result columns of the access log read (my-access-log.ts, DAN-859-1) and its tests.
  "entry_id",
  "opened_at",
  "reader_role",
  "reader_given_name",
  "reader_family_name",
  // Result column of institution.enroll_with_code (institution-enrollment.ts, DAN-853-1b).
  "enrolled_course_id",
  // Result column of the work references (work-ref, ARH-S8c-3b) and its tests.
  "shown_id",
  // Result columns of the work opener (open-work.ts, DAN-811) and its tests.
  "current_revision",
  "document_hash",
  "evidence_domain_id",
  "evidence_profile_id",
  "head_segment_hash",
  "key_base64url",
  "key_id",
  "key_version",
  "last_sequence_to",
  "last_signed_at", // IZV-RUTE-1a
  "revoked_at",
  "valid_from",
  "valid_to",
  // Result columns of the evidence commit context and transaction (commit-context.ts,
  // commit-evidence.ts, DAN-815) and their tests.
  "committed_revision",
  "evidence_package_id",
  "max_payload_bytes",
  "receipt_id",
  "receipt_payload",
  "transaction_known",
  // Result columns of the worker's pending backlog (pending-receipt-queue.ts, DAN-820) and its tests.
  "oldest_created_at",
  "pending_count",
  // Additional result columns of mentorship and submission reads (Ductus#2028).
  "after_deadline",
  "assignment_id",
  "mentorship_id",
  "requested_minute",
  "submission_id",
  // Result column of the live view publish (live-state.ts) and its tests.
  "write_token",
  // Result columns of the notice acknowledgment port and its tests.
  "acknowledged_at",
  "notice_fingerprint",
  // Result column of the replay source (replay-source.ts, DAN-818) and its tests.
  "segment_hashes",
  // Result columns of the replay resolutions (replay-source.ts, F4-EDI-R05-SRV) and their tests.
  "segment_hash",
  "conflict_base_revision",
  // Result columns of the WebAuthn credential port (webauthn-credentials.ts, DAN-840) and its tests.
  "credential_id",
  "public_key",
  "sign_count",
  // A column of pgboss.job that the job queue test reads (DAN-820).
  "retry_count",
  // The alias of the institution slug in the current-actor statement
  // (current-actor.ts, S-0.18, DAN-731).
  "institution_slug",
  // PostgreSQL setting names (pg_settings.name) that the log-settings check
  // reads; its tests state them as the keys of a settings row.
  "log_statement",
  "log_min_duration_statement",
  "log_min_duration_sample",
  "log_statement_sample_rate",
  "log_transaction_sample_rate",
  "log_parameter_max_length",
  "log_parameter_max_length_on_error",
  "log_min_error_statement",
  "debug_print_parse",
  "debug_print_rewritten",
  "debug_print_plan",
  // SQL keywords that the withActor tests (with-actor.test.ts) use as the
  // prefix of a statement whose answer a fake pool replaces.
  "COMMIT",
  "DISCARD",
  "ROLLBACK",
];
// Keys the redact tests feed in as sensitive input, in the letter case and
// spelling a caller could send them: the test is that redact drops their
// values whatever the spelling. Only in server/log.
const REDACTION_INPUT_KEYS = [
  "Authorization",
  "AUTHORIZATION",
  "set_cookie",
  "Snapshot",
  "first_name",
  "Surname",
  "OIB",
  "Tekst",
  "Prezime",
  "Naslov",
];
// CI-ISTI-SADRZAJ: names of the GitHub API that scripts/ci/tested.ts reads.
const GITHUB_API_NAMES = [
  "full_name",
  "head_repository",
  "head_sha",
  "html_url",
  "merge_commit_sha",
  "referenced_workflows",
  "run_attempt",
  "total_count",
  "workflow_runs",
];
// AWS KMS API field names (AWS KMS API Reference: Sign, Verify, GetPublicKey),
// which the AWS SDK (@aws-sdk/client-kms) takes and returns as they are. The
// keys adapter is ported from Ductus src/adapters/crypto (S-0.19, DAN-732). A
// closed list of exact names, only for properties, only in server/external/keys
// and its fake KMS in test-support/fake-kms.
const AWS_KMS_NAMES = [
  "KeyId",
  "KeySpec",
  "KeyUsage",
  "Message",
  "MessageType",
  "PublicKey",
  "Signature",
  "SignatureValid",
  "SigningAlgorithm",
  "SigningAlgorithms",
];
// LTI13-SRV: wire names fixed by the IMS LTI 1.3 specifications and RFC 7523
// (claims, OAuth form fields, NRPS members); they are not ours to rename.
const LTI13_NAMES = [
  "accept_types",
  "client_assertion",
  "client_assertion_type",
  "context_memberships_url",
  "deep_link_return_url",
  "person_sourcedid",
  "user_id",
  "user_username",
];
// S-0.19 (DAN-732): names in server/external/storage, ported from Ductus
// src/adapters/evidence at d52a92c3 with the same assertions. Only in that
// folder; a closed list of exact names, only for properties.
const STORAGE_NAMES = [
  // Amazon S3 API Reference, "Error responses" (error codes the adapter maps
  // to fixed reasons).
  "RequestTimeTooSkewed",
  "SignatureDoesNotMatch",
  "AuthorizationHeaderMalformed",
  "InvalidAccessKeyId",
  // The header name as the AWS SigV4 test suite writes it (s3-signature.test.ts).
  "Host",
  // Invented credential variables of the storage configuration tests.
  "EVIDENCE_S3_FAK_A_KEY_ID",
  "EVIDENCE_S3_FAK_A_SECRET",
  "EVIDENCE_S3_FAK_B_KEY_ID",
  "EVIDENCE_S3_FAK_B_SECRET",
];
// S-1L.1 (DAN-768): keys of the interface catalogues in locales/ that are the
// values the server sends (work types, AI policies and purposes, states of a
// work, record and view kinds). The catalogues are ported from Ductus
// src/lib/i18n at d52a92c3 with no text changed, and a screen reads a text by
// the value it got (`workTypes[workType]`), so the keys keep that spelling. A
// closed list of exact names, only for properties, only in locales/.
const LOCALE_KEYS = [
  "bachelor_thesis",
  "doctoral_thesis",
  "fast_path",
  "has_gaps",
  "in_progress",
  "literature_search",
  "live_view",
  "master_thesis",
  "not_observed",
  "not_started",
  "notice_pending",
  "partially_allowed",
  "process_summary",
  "seminar_paper",
  "seminar_teacher",
  "short_paper",
  "specialist_thesis",
  "submitted_text",
  "with_gaps",
];
// ESTree node types: ESLint fixes them as the method names of a rule visitor
// (scripts/lint-rules). A closed list of exact names, only for object-literal
// methods, never variables, functions or types.
const ESTREE_NODE_NAMES = [
  "Program",
  "ImportDeclaration",
  "ExportNamedDeclaration",
  "ExportAllDeclaration",
  "ImportExpression",
  "CallExpression",
  "TSImportType",
  "TSExternalModuleReference",
  // local/no-dynamic-load (DAN-770).
  "MetaProperty",
  "TSImportEqualsDeclaration",
  "MemberExpression",
  "Property",
  "ImportSpecifier",
  "ImportDefaultSpecifier",
  "ImportNamespaceSpecifier",
  "ExportSpecifier",
  // Exports of a file with a NODE_IMPORTS_ALLOWED import (DAN-822-4).
  "ExportDefaultDeclaration",
  "TSExportAssignment",
  "Literal",
  "TemplateElement",
  // local/no-hardcoded-text (DAN-780).
  "Identifier",
  "PrivateIdentifier",
  "JSXIdentifier",
  "JSXText",
  "NewExpression",
  "TemplateLiteral",
];

// The naming rule, with extra exact property names (`properties`) and extra
// exact destructured names (`destructured`) for the folders of one block.
// Test code, which may use the contract fake server (local/no-fake-server-import).
const TEST_ONLY_FILES = [
  "**/*.test.ts",
  "server/test-server/**",
  "test-support/**",
  "packages/test-fakes/**",
];

function namingConvention(properties: string[], destructured: string[]): Linter.RuleEntry {
  return [
    "error",
    { selector: "default", format: ["camelCase"] },
    { selector: "variable", format: ["camelCase", "PascalCase", "UPPER_CASE"] },
    { selector: "typeLike", format: ["PascalCase"] },
    // A leading underscore marks a parameter the function does not read
    // (`_`, `_name`), as in the code ported from Ductus (S-0.17).
    { selector: "parameter", format: ["camelCase"], leadingUnderscore: "allow" },
    {
      selector: ["property", "method", "accessor"],
      modifiers: ["requiresQuotes"],
      format: null,
    },
    {
      selector: "property",
      filter: {
        regex: `^(?:${[...WIRE_NAMES, ...FIXED_NAMES, ...ENV_NAMES, ...COLUMN_NAMES, ...properties].join("|")})$`,
        match: true,
      },
      format: null,
    },
    {
      selector: ["variable", "parameter"],
      modifiers: ["destructured"],
      filter: { regex: `^(?:${[...COLUMN_NAMES, ...destructured].join("|")})$`, match: true },
      format: null,
    },
    {
      selector: "objectLiteralMethod",
      filter: { regex: `^(?:${ESTREE_NODE_NAMES.join("|")})$`, match: true },
      format: null,
    },
  ];
}

/** The files of a file → rules table, grouped by rule. */
function rulesByFile(table: Readonly<Record<string, readonly string[]>>): Record<string, string[]> {
  const byRule: Record<string, string[]> = {};
  for (const [file, rules] of Object.entries(table)) {
    for (const rule of rules) (byRule[rule] ??= []).push(file);
  }
  return byRule;
}

export default defineConfig(
  { ignores: ["**/node_modules/", "**/dist/", "**/coverage/"] },
  { ignores: [...PENDING_TESTS] },
  {
    linterOptions: { noInlineConfig: true },
    plugins: { "@typescript-eslint": tseslint.plugin, local: localPlugin },
    languageOptions: { parser: tseslint.parser, sourceType: "module", ecmaVersion: "latest" },
  },
  {
    // Any script extension other than lowercase .ts, in any letter case (x.TS, x.Js).
    files: ["**/*.{[cCmM],}[jJtT][sS]{[xX],}"],
    ignores: ["**/*.ts"],
    rules: { "local/only-ts": "error" },
  },
  {
    files: ["**/*.ts"],
    rules: {
      "local/kebab-case-filename": "error",
      "local/test-file-suffix": "error",
      "local/import-boundary": "error",
      // Areas import each other only as docs/server-map.md §2 allows (S-1A-b).
      "local/area-boundary": "error",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/consistent-type-definitions": ["error", "type"],
      "no-restricted-syntax": [
        "error",
        { selector: "TSEnumDeclaration", message: "enum is not allowed; use a union of literals." },
      ],
      "@typescript-eslint/naming-convention": namingConvention([], []),
      // naming-convention skips named imports; a renamed import or export is
      // checked here (DAN-757).
      "local/renamed-import-name": "error",
    },
  },
  {
    // PLAN §3, rule 3: routes.ts holds no logic, only route declarations. The
    // enum ban is repeated because these options replace the block above.
    files: ["server/**/routes.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        { selector: "TSEnumDeclaration", message: "enum is not allowed; use a union of literals." },
        ...[
          "IfStatement",
          "SwitchStatement",
          "ForStatement",
          "ForInStatement",
          "ForOfStatement",
          "WhileStatement",
          "DoWhileStatement",
          "TryStatement",
          "ConditionalExpression",
          "AwaitExpression",
          "LogicalExpression",
          "ChainExpression",
          "ThrowStatement",
        ].map((selector) => ({ selector, message: "routes.ts holds no logic (PLAN §3, rule 3)." })),
      ],
    },
  },
  {
    // snake_case meets the code only here (docs/CODE_STYLE.md, rule 9).
    files: ["server/database/**/*.ts", "tests/db/**/*.ts"],
    rules: {
      "@typescript-eslint/naming-convention": namingConvention(DATABASE_NAMES, DATABASE_NAMES),
    },
  },
  {
    files: [
      "server/external/lti13/**/*.ts",
      "server/http/lti13/**/*.ts",
      "server/contracts/routes/lti13.ts",
    ],
    rules: { "@typescript-eslint/naming-convention": namingConvention(LTI13_NAMES, []) },
  },
  {
    files: ["server/external/storage/**/*.ts"],
    rules: { "@typescript-eslint/naming-convention": namingConvention(STORAGE_NAMES, []) },
  },
  {
    files: ["locales/**/*.ts"],
    rules: { "@typescript-eslint/naming-convention": namingConvention(LOCALE_KEYS, []) },
  },
  {
    files: ["server/log/**/*.ts"],
    rules: { "@typescript-eslint/naming-convention": namingConvention(REDACTION_INPUT_KEYS, []) },
  },
  {
    files: ["scripts/ci/tested.ts", "scripts/ci/tested.test.ts"],
    rules: { "@typescript-eslint/naming-convention": namingConvention(GITHUB_API_NAMES, []) },
  },
  {
    files: ["server/external/keys/**/*.ts", "test-support/fake-kms/**/*.ts"],
    rules: { "@typescript-eslint/naming-convention": namingConvention(AWS_KMS_NAMES, []) },
  },
  // The database driver stays behind server/database (PLAN §3, rule 4; Ductus
  // eslint.config.mjs at d52a92c3, S-0.17). This development guard covers
  // literal specifiers in static imports, import() and calls such as require;
  // it does not resolve computed ones. Inline directives are off (above).
  {
    files: ["**/*.ts"],
    plugins: { "database-boundary": databaseBoundaryPlugin },
    rules: {
      "database-boundary/no-restricted-dynamic-imports": "error",
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { regex: PG_SPECIFIER, message: "Database access goes through server/database only." },
          ],
        },
      ],
    },
  },
  {
    // The database tests check the database directly. The session-GUC guard
    // (server/database/session-guc-scope.test.ts) is inside server/database.
    // test-support/database (S-1F-e) opens the migrated test databases.
    files: ["server/database/**", "tests/db/**", "test-support/database/**"],
    rules: {
      "no-restricted-imports": "off",
      "database-boundary/no-restricted-dynamic-imports": "off",
    },
  },
  {
    // The fake server from the contracts (U8) answers with made-up vectors and
    // never reaches production code. Its own rule, so the database exception
    // to no-restricted-imports below or above cannot switch it off.
    // server/contracts/fake-server-production.test.ts also walks the import graph of the
    // production entry point.
    files: ["**/*.ts"],
    ignores: TEST_ONLY_FILES,
    rules: { "local/no-fake-server-import": "error" },
  },
  {
    // Production server code loads modules only by a static import, through an
    // allow-list (S-1A-c, DAN-770). Tests are left out as a class: production
    // code cannot import them (testCode above), and
    // tests/lint/dynamic-load.test.ts checks the two sets cover all of server/.
    files: ["server/**/*.ts"],
    ignores: ["server/**/*.test.ts"],
    rules: { "local/no-dynamic-load": "error" },
  },
  {
    // Interface text lives in locales/ (S-1L.2, DAN-780). Left out: tests and
    // fixtures (TEXT_EXEMPT) and the transitional list (TEXT_TRANSITIONAL, empty since DAN-782).
    files: ["server/**/*.ts"],
    ignores: [...TEXT_EXEMPT, ...TEXT_TRANSITIONAL],
    rules: { "local/no-hardcoded-text": "error" },
  },
  // The copied Ductus backend (migracija/kopija-ductus-backend): each listed
  // file is exempt only from the rules named for it, after every block above
  // that sets those rules. Placing the copied areas and their snake_case rows
  // in Ductura's structure takes the files off the list.
  ...Object.entries(rulesByFile(COPIED_LINT_TRANSITIONAL)).map(([rule, files]) => ({
    files,
    rules: { [rule]: "off" as const },
  })),
  // Last on purpose: switches off every rule that could fight Prettier, also in
  // blocks above. tests/format/format.test.ts checks the resolved config.
  prettierOff,
);
