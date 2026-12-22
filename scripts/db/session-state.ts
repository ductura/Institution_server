// POGON-NEON-PRIPREMA: finds SQL that needs a session, in the text of the
// server and of the migrations. Over a transaction pooler (pooled-url.ts) a
// SET, a session advisory lock, LISTEN or a temporary table outside its
// transaction is lost or, worse, left for the next client. The test holds the
// whole tree to none of them. Not exported from index.ts: this file loads the
// TypeScript compiler, which the tools behind index.ts do not need.
import ts from "typescript";

export type SessionState =
  "listen" | "session_lock" | "set" | "set_config" | "prepare" | "hold_cursor" | "temporary_table";

// Upper-case keywords only: every statement in this repository is written so,
// and an English message ("Set the ...") is then no statement.
const PATTERNS: readonly (readonly [SessionState, RegExp])[] = [
  ["listen", /(?:^|;)\s*(?:UN)?LISTEN\s+["\w*]/u],
  // pg_advisory_xact_lock and pg_try_advisory_xact_lock end with the transaction.
  ["session_lock", /\bpg_(?:try_)?advisory_(?:lock|unlock)(?:_shared|_all)?\b/iu],
  [
    "set",
    /(?:^|;)\s*(?:SET\s+(?:SESSION\b|ROLE\b|TIME\s+ZONE\b|(?!LOCAL\b|CONSTRAINTS\b|TRANSACTION\b)[a-z_.]+\s*(?:=|\bTO\b))|RESET\s+[A-Za-z_])/u,
  ],
  ["set_config", /\bset_config\s*\((?:[^()]|\([^()]*\))*,\s*(?:false|'f(?:alse)?'|'off')\s*\)/iu],
  ["prepare", /(?:^|;)\s*(?:PREPARE|DEALLOCATE)\s+["\w]/u],
  ["hold_cursor", /\bWITH\s+HOLD\b/u],
  [
    "temporary_table",
    /\bCREATE\s+(?:LOCAL\s+)?TEMP(?:ORARY)?\s+TABLE\b(?![^;]*\bON\s+COMMIT\s+DROP\b)/u,
  ],
];

/** The kinds of session state the SQL text `sql` would need; comments are not read. */
export function sessionStateIn(sql: string): SessionState[] {
  const text = sql.replace(/\/\*[\s\S]*?\*\//gu, " ").replace(/--[^\n]*/gu, " ");
  return PATTERNS.filter(([, pattern]) => pattern.test(text)).map(([kind]) => kind);
}

/** The string and template texts of a TypeScript source; a `${…}` in a template reads as `x`. */
export function stringsOf(source: string, fileName = "source.ts"): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node)) found.push(node.text);
    if (ts.isTemplateExpression(node)) {
      found.push(
        node.head.text + node.templateSpans.map((span) => `x${span.literal.text}`).join(""),
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, false));
  return found;
}
