// LOK-ROK-DEMO: loads the demo exam terms of ispitni-rokovi.json into the two
// invented login institutions of the local stack, through the API only
// (POST /api/v1/institution/faculty-exam-terms as the institution's
// administrator), then checks the administrator's list and, for "erf", the
// nearest term on a student's works. Local stack only (`pnpm lokalno`), never
// staging or production; the terms are a deliberately partial projection.
//
//   pnpm demo:ispitni-rokovi [--izravno] [--izvor=<origin>] [--student=<account>]
//
// --izravno and --izvor= are the `pnpm lokalno` flags (parseFlags).
//
// "Demo fakultet B" has no administrator in db/main/local/seed.sql: the script
// signs its first teacher in once (the login creates the account) and appoints
// it the way the seed appoints demo-admin (institution.appoint_institution_admin
// over the local superuser connection). Rerunning changes nothing: the same
// day, name and source returns the standing term.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { connectLockClient } from "../../server/database/index.ts";
import {
  adminTarget,
  assertLocal,
  DATABASE,
  databaseUrl,
  ISSUER,
  LOCAL_DIR,
  loginUrl,
  parseFlags,
  signInSession,
  stackOptions,
} from "../lokalno/index.ts";

export type TermBody = { name: string; startsOn: string; sourceUrl: string };
export type Plan = Record<"erf" | "fpz", TermBody[]>;

/** Where each fixture key lands: the invented institution and its administrator. */
export const INSTITUTIONS = Object.freeze({
  erf: {
    slug: "demo-fakultet",
    admin: "sim:nastavnik:demo-admin@demo.ductus.test",
    appoint: false,
  },
  fpz: { slug: "demo-fakultet-b", admin: "demo-b-teacher", appoint: true },
});
const DEFAULT_STUDENT = "demo-student"; // seed.sql: the seminar work of group A
const REQUEST_REF = "lokalni-demo-rokovi";
const PLAN_FILE = new URL("./ispitni-rokovi.json", import.meta.url);

const DAY = /^\d{4}-\d{2}-\d{2}$/u;

/** Validates the fixture: both keys, 1 to 20 https terms each, demoOnly set. */
export function parsePlan(raw: unknown): Plan {
  const fail = (why: string): never => {
    throw new Error(`ispitni-rokovi.json: ${why}`);
  };
  if (typeof raw !== "object" || raw === null) return fail("not an object");
  const doc = raw as { demoOnly?: unknown; institutions?: unknown };
  if (doc.demoOnly !== true) fail("demoOnly must be true");
  if (!Array.isArray(doc.institutions)) return fail("institutions is not a list");
  const plan: Partial<Plan> = {};
  for (const entry of doc.institutions as { localFixtureKey?: unknown; posts?: unknown }[]) {
    const key = entry.localFixtureKey;
    if (key !== "erf" && key !== "fpz") return fail(`unknown key ${String(key)}`);
    if (plan[key] !== undefined) fail(`${key} twice`);
    if (!Array.isArray(entry.posts) || entry.posts.length < 1 || entry.posts.length > 20)
      fail(`${key}: 1 to 20 posts`);
    plan[key] = (entry.posts as unknown[]).map((post, i) => {
      const { name, startsOn, sourceUrl, ...rest } = (post ?? {}) as Record<string, unknown>;
      if (
        typeof name !== "string" ||
        name.length < 1 ||
        name.length > 120 ||
        typeof startsOn !== "string" ||
        !DAY.test(startsOn) ||
        typeof sourceUrl !== "string" ||
        !sourceUrl.startsWith("https://") ||
        Object.keys(rest).length > 0
      )
        fail(`${key}[${i}] is not { name, startsOn, sourceUrl }`);
      return { name, startsOn, sourceUrl } as TermBody;
    });
  }
  if (plan.erf === undefined || plan.fpz === undefined) fail("needs erf and fpz");
  return plan as Plan;
}

const same = (a: TermBody, b: TermBody) =>
  a.name === b.name && a.startsOn === b.startsOn && a.sourceUrl === b.sourceUrl;

/** The posted terms the administrator's list does not show. */
export function missingTerms(posted: TermBody[], listed: TermBody[]): TermBody[] {
  return posted.filter((term) => !listed.some((entry) => same(term, entry)));
}

/** The term a student should see: the earliest one on or after `today` (YYYY-MM-DD). */
export function nearestTerm(listed: TermBody[], today: string): TermBody | null {
  const ahead = listed
    .filter((term) => term.startsOn >= today)
    .sort((a, b) => a.startsOn.localeCompare(b.startsOn) || a.name.localeCompare(b.name));
  return ahead[0] ?? null;
}

/** Today in Zagreb, as the server dates terms. */
export function zagrebToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Zagreb" }).format(now);
}

const STUDENT_FLAG = "--student=";

/** The `pnpm lokalno` flags (--izravno, --izvor=) plus --student=<account>. */
export function parseArgs(argv: readonly string[]): {
  direct: boolean;
  origin?: string;
  student: string;
} {
  const students = argv.filter((arg) => arg.startsWith(STUDENT_FLAG));
  if (students.length > 1) throw new Error("--student given twice");
  const flags = parseFlags(argv.filter((arg) => !arg.startsWith(STUDENT_FLAG)));
  return { ...flags, student: students[0]?.slice(STUDENT_FLAG.length) || DEFAULT_STUDENT };
}

type Session = Awaited<ReturnType<typeof signInSession>>;

async function call<T>(session: Session, path: string, body?: object): Promise<[number, T]> {
  const response = await session.api(path, body);
  const status = response.status;
  const text = await response.text();
  return [status, (text === "" ? null : JSON.parse(text)) as T];
}

async function signOut(session: Session) {
  const response = await session.api("auth/logout", {});
  await response.body?.cancel();
}

async function appointAdmin(slug: string, subject: string) {
  const target = adminTarget(databaseUrl(process.env, LOCAL_DIR));
  const client = await connectLockClient(loginUrl(target, target.user, target.password, DATABASE), {
    attempts: 3,
    delayMs: 1000,
  });
  try {
    const { rows } = await client.query<{ id: string }>(
      `SELECT u.id FROM identity.user_account u
         JOIN identity.institution i ON i.id = u.institution_id
        WHERE i.slug = $1 AND u.oidc_issuer = $2 AND u.oidc_subject = $3`,
      [slug, ISSUER, subject],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error(`${subject} has no account in ${slug}`);
    const { rows: done } = await client.query<{ appointed: boolean }>(
      "SELECT institution.appoint_institution_admin($1, $2) AS appointed",
      [id, REQUEST_REF],
    );
    return done[0]?.appointed === true;
  } finally {
    await client.end();
  }
}

async function loadInstitution(origin: string, key: keyof Plan, posts: TermBody[]) {
  const where = INSTITUTIONS[key];
  if (where.appoint) {
    // The first login creates the account; the appointment needs it.
    await signOut(await signInSession(origin, ISSUER, where.admin));
    const fresh = await appointAdmin(where.slug, where.admin);
    console.log(`${key}: administrator ${fresh ? "postavljen" : "već postoji"}.`);
  }
  const admin = await signInSession(origin, ISSUER, where.admin);
  try {
    for (const post of posts) {
      const [status] = await call(admin, "institution/faculty-exam-terms", post);
      if (status !== 201) throw new Error(`${key}: POST ${post.startsOn} HTTP ${status}`);
    }
    const [status, list] = await call<{ terms: TermBody[] }>(
      admin,
      "institution/faculty-exam-terms",
    );
    if (status !== 200) throw new Error(`${key}: GET HTTP ${status}`);
    const missing = missingTerms(posts, list.terms);
    if (missing.length > 0)
      throw new Error(`${key}: na popisu nedostaje ${missing.map((t) => t.startsOn).join(", ")}`);
    console.log(`${key}: ${posts.length} rokova poslano, popis ima ${list.terms.length}.`);
    return list.terms;
  } finally {
    await signOut(admin);
  }
}

async function checkStudent(origin: string, account: string, listed: TermBody[]) {
  const expected = nearestTerm(listed, zagrebToday());
  const student = await signInSession(origin, ISSUER, account);
  try {
    const [status, body] = await call<{
      works: { facultyExamTerm?: TermBody | null }[];
    }>(student, "student/works");
    if (status !== 200) throw new Error(`student/works HTTP ${status}`);
    if (body.works.length === 0) throw new Error(`${account} nema nijedan rad`);
    for (const work of body.works) {
      const shown = work.facultyExamTerm ?? null;
      const ok = shown === null ? expected === null : expected !== null && same(shown, expected);
      if (!ok)
        throw new Error(
          `student/works: rok ${shown?.startsOn ?? "null"}, očekivan ${expected?.startsOn ?? "null"}`,
        );
    }
    console.log(
      `erf: student/works, ${body.works.length} radova, najbliži rok ${expected?.startsOn ?? "nema"}.`,
    );
  } finally {
    await signOut(student);
  }
}

async function main() {
  assertLocal(process.env);
  const { direct, origin: chosen, student } = parseArgs(process.argv.slice(2));
  const { origin } = stackOptions(direct, undefined, chosen);
  const plan = parsePlan(JSON.parse(readFileSync(PLAN_FILE, "utf8")));
  const erf = await loadInstitution(origin, "erf", plan.erf);
  await checkStudent(origin, student, erf);
  await loadInstitution(origin, "fpz", plan.fpz);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
