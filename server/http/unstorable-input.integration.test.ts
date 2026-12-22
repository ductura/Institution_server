// ARH-S9c: no operation with a body or a query answers 503 to input the
// database could not store. The real server runs as in
// server-smoke.integration.test.ts, but its transactions reach a stand-in that
// knows the session, reports every value PostgreSQL could not store and fails
// every other statement. So a NUL, half a surrogate pair or a day the calendar
// does not have must be refused before the database.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { Value } from "@sinclair/typebox/value";
import type { Plugin } from "esbuild";
import { afterAll, beforeAll, expect, it } from "vitest";

import { buildServer, SERVER_NODE_FLAGS } from "../../scripts/build/index.ts";

import { type RouteContract, ROUTES } from "../contracts/index.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const ORIGIN = "https://ductura.example.invalid";

// Every session is a person of its own, so no account reaches its rate limit.
const STAND_IN = `
export function withLogCheck() {
  return (token, fn) => fn({ query: async (text, values = []) => {
    const sent = values.map((v) => typeof v === "string" ? v : JSON.stringify(v) ?? "").join(" ");
    if (/\\u0000|\\\\u0000|\\p{Surrogate}|\\\\ud800|2026-02-30|0000-\\d\\d-\\d\\d/u.test(sent))
      console.error("UNSTORABLE " + Number(token));
    if (text.includes("app.my_second_factor()")) return { rowCount: 1, rows: [{ status: {
      required: false, admin_required: false, teacher_required: false, totp: "none",
      webauthn: false, confirmed: false, recovery_codes_left: 0, locked: false } }] };
    if (text.startsWith("SELECT user_id, institution_id")) return { rowCount: 1, rows: [{
      user_id: "00000000-0000-4000-8000-" + token.slice(-12),
      institution_id: "00000000-0000-4000-8000-000000000001", institution_slug: "izmisljena" }] };
    throw Object.assign(new Error("stand-in"), { code: "22021" });
  } });
}`;
const standIn: Plugin = {
  name: "stand-in-database",
  setup(build) {
    build.onLoad({ filter: /server[\\/]database[\\/]log-settings\.ts$/ }, ({ path }) => ({
      contents:
        readFileSync(path, "utf8").replace(
          "export function withLogCheck(",
          "export function realWithLogCheck(",
        ) + STAND_IN,
      loader: "ts",
      resolveDir: dirname(path),
    }));
  },
};

type Json = Record<string, unknown>;
type VectorRequest = {
  headers: Record<string, string>;
  params?: Record<string, string>;
  query?: Record<string, string>;
  body?: unknown;
};
type Case = { route: RouteContract; request: VectorRequest; kind: string; body: unknown };

/** The body once per string in it, with that string changed. */
function* changed(value: unknown, change: (text: string) => string): Generator {
  if (typeof value === "string") yield change(value);
  if (typeof value !== "object" || value === null) return;
  for (const [key, inner] of Object.entries(value)) {
    for (const next of changed(inner, change)) {
      const copy = (Array.isArray(value) ? [...(value as unknown[])] : { ...value }) as Json;
      copy[key] = next;
      yield copy;
    }
  }
}

const DAY = /^\d{4}-\d{2}-\d{2}(?=T|$)/u;
const POISONS: Readonly<Record<string, (text: string) => string>> = {
  nul: (text) => `${text.slice(0, -1)}\u0000`,
  "half a pair": (text) => `${text.slice(0, -1)}\ud800`,
  "no such day": (text) => text.replace(DAY, "2026-02-30"),
  "year 0000": (text) => text.replace(DAY, "0000-02-03"),
};

// `accessed` of a source is kept as text inside its document and the database
// never reads it as a date, so the year 0000 there is stored like any text.
const KEPT_AS_TEXT = new Set(["student.work-sources.put: year 0000"]);

/** Per operation and poison: every body of its vectors the schema alone lets through. */
function casesOf(route: RouteContract): Case[] {
  const { vectors } = JSON.parse(
    readFileSync(join(ROOT, `server/contracts/vectors/${route.id}.json`), "utf8"),
  ) as { vectors: { request: VectorRequest }[] };
  const schema = route.request.body!;
  const valid = vectors.filter(({ request }) => Value.Check(schema, request.body));
  return Object.entries(POISONS).flatMap(([kind, poison]) => {
    if (KEPT_AS_TEXT.has(`${route.id}: ${kind}`)) return [];
    for (const { request } of valid) {
      const bodies = [...changed(request.body, poison)].filter(
        (body) =>
          Value.Check(schema, body) && JSON.stringify(body) !== JSON.stringify(request.body),
      );
      if (bodies.length > 0) return bodies.map((body) => ({ route, request, kind, body }));
    }
    return [];
  });
}

let dir: string | undefined;
let child: ChildProcess | undefined;
let port = 0;
let errors = "";

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "ductura-unstorable-"));
  const outfile = join(dir, "server.js");
  await buildServer(ROOT, outfile, [standIn]);
  const started = spawn(process.execPath, [...SERVER_NODE_FLAGS, outfile], {
    cwd: dir,
    env: {
      PATH: process.env.PATH ?? "",
      PORT: "0",
      APP_DATABASE_URL: "postgres://app:izmisljeno@db.invalid:5432/ductura",
      APP_ORIGIN: ORIGIN,
      OIDC_CLIENT_SECRET: "izmisljeno",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child = started;
  started.stderr.on("data", (chunk: Buffer) => (errors += String(chunk)));
  port = await new Promise<number>((resolve, reject) => {
    let output = "";
    started.once("exit", () => reject(new Error("the server ended")));
    started.stdout.on("data", (chunk: Buffer) => {
      output += String(chunk);
      const line = output.split("\n").find((l) => l.includes("server.listening"));
      if (line !== undefined) resolve((JSON.parse(line) as { port: number }).port);
    });
  });
}, 60_000);

afterAll(() => {
  child?.kill("SIGKILL");
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
});

let sessions = 0;
async function answerOf({ route, request, body }: Case) {
  const session = (sessions += 1);
  const path = route.path.replace(/\{(\w+)\}/gu, (_, name: string) =>
    encodeURIComponent(request.params?.[name] ?? "x"),
  );
  const query = new URLSearchParams(request.query).toString();
  const answer = await fetch(`http://127.0.0.1:${port}${path}${query === "" ? "" : `?${query}`}`, {
    method: route.method,
    headers: {
      ...request.headers,
      origin: ORIGIN,
      ...(body === undefined
        ? {}
        : { "content-type": route.request.contentType ?? "application/json" }),
      cookie: `__Host-ductus_session=${String(session).padStart(43, "0")}`,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: "manual",
  });
  await answer.arrayBuffer();
  return { session, status: answer.status };
}

const routes = ROUTES as readonly RouteContract[];

type Seen = { id: string; kind: string; status: number; reached: boolean };
async function seenOf(cases: readonly Case[]): Promise<Seen[]> {
  const seen: (Omit<Seen, "reached"> & { session: number })[] = [];
  const pending = cases.values();
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (const each of pending)
        seen.push({ id: each.route.id, kind: each.kind, ...(await answerOf(each)) });
    }),
  );
  const reached = new Set(
    [...errors.matchAll(/^UNSTORABLE (\d+)$/gmu)].map(([, session]) => Number(session)),
  );
  return seen.map(({ session, ...rest }) => ({ ...rest, reached: reached.has(session) }));
}
const idsOf = (seen: readonly Seen[]) => [...new Set(seen.map(({ id }) => id))].sort();

// These answer 503 here to every body, the clean one too, and no such value is
// in what they send: the first four read the work or the institution before
// their own reader judges the body, the others are not configured in this server.
const BEFORE_THE_BODY = [
  "institution.roster-imports.post",
  "institution.teacher-imports.post",
  "live.document.put",
  "student.work-sources.import.post",
];
const NOT_CONFIGURED = [
  "auth.backchannel-logout.post",
  "lti.initiation.post",
  "lti.launch.post",
  "push.subscription.put",
];

it("no operation with a body sends the database a value it could not store", async () => {
  const cases = routes.filter((r) => r.request.body !== undefined).flatMap(casesOf);
  const seen = await seenOf(cases);
  expect(seen.filter(({ reached }) => reached)).toEqual([]);
  expect(idsOf(seen.filter(({ status }) => status === 503))).toEqual(
    [...BEFORE_THE_BODY, ...NOT_CONFIGURED].sort(),
  );
  // The guard is worth something only while it has cases and they are refused.
  expect(idsOf(seen).length).toBeGreaterThan(170);
  expect(idsOf(seen.filter(({ status }) => status === 422)).length).toBeGreaterThan(150);
}, 60_000);

it("no operation with a query sends the database a value it could not store", async () => {
  const cases = routes.flatMap((route): Case[] => {
    const { vectors } = JSON.parse(
      readFileSync(join(ROOT, `server/contracts/vectors/${route.id}.json`), "utf8"),
    ) as { vectors: { request: VectorRequest }[] };
    const names = Object.keys((route.request.query as { properties?: object })?.properties ?? {});
    const base = vectors[0]?.request ?? { headers: {} };
    const known = Object.assign({}, ...vectors.map(({ request }) => request.query ?? {})) as Record<
      string,
      string
    >;
    return names.flatMap((name) =>
      Object.entries({
        nul: `${known[name] ?? "x"}\u0000`,
        "no such day": "2026-02-30T00:00:00.000Z",
        "no such short day": "2026-02-30",
        "year 0000": "0000-02-03T00:00:00.000Z",
        "short year 0000": "0000-02-03",
      }).map(([kind, value]) => ({
        route,
        request: { ...base, query: { ...known, [name]: value } },
        kind: `${name}: ${kind}`,
        body: base.body,
      })),
    );
  });
  const seen = await seenOf(cases);
  expect(seen.filter(({ reached }) => reached)).toEqual([]);
}, 60_000);
