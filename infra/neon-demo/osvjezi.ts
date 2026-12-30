// Owner's refresh of the isolated Neon demo databases (README.md, "Prijelaz"):
//
//   node infra/neon-demo/osvjezi.ts --stanje   state only, changes nothing
//   node infra/neon-demo/osvjezi.ts            state, copy, migration, check
//   --bez-pravne                                only with --stanje
//
// Asks for the two owner URLs without echo and keeps them in memory only: they
// are never printed, written or passed in argv (child processes get the
// password as PGPASSWORD). Migrating is left to release:migrate and
// migrate-locked.ts (docs/OPERATIONS.md §4.1); this file only asks, checks the
// target and orders the steps. A partial migration requires inspection.
//
// Exit 0: done. Exit 1: a step failed. Exit 2: refused, nothing was changed.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { pathToFileURL } from "node:url";
import { databaseNamed, readMigrations } from "../../scripts/db/index.ts";
import {
  BACKUP_DIR_ENV,
  PG_BIN_DIR_ENV,
  processLaunch,
  splitPassword,
} from "../../scripts/operations/backup/index.ts";
import {
  READY_TIMEOUT_ENV,
  READY_URL_ENV,
  RELEASE_URL_ENV,
  type ReleaseConfig,
  type ReleasePlan,
  holdReleaseLock,
  planRelease,
  releaseMigrateMain,
  runMigrateLocked,
  runPsql,
  waitReady,
} from "../../scripts/operations/release-migrate/index.ts";
import {
  AGE_RECIPIENT_ENV,
  isAgeRecipient,
  DEFAULT_RETENTION_DAYS,
  type Launch,
} from "../../server/backup/index.ts";

import { DEMO_REFUSAL, requireDemoSource, allowedTransition } from "./source-pin.ts";

type Env = Readonly<Record<string, string | undefined>>;
type Target = Exclude<ReturnType<typeof targetOf>, string>;
type Input = {
  hidden?: (question: string) => Promise<string>;
  visible?: (question: string) => Promise<string>;
  write?: (line: string) => void;
};
type Rehearsal = { host?: string; sslmode?: string; readyUrl?: string };
type Facts = {
  server: number;
  bytes: string;
  set: boolean;
  admin: boolean;
  groups: number;
  foreign: number;
  dump: boolean;
};
type Ready = Facts & { plan: Extract<ReleasePlan, { ok: true }>; top: string | undefined };
const ROOT = resolve(import.meta.dirname, "../..");
/** The one demo project; demo.ts refuses every other host too. */
export const HOST = "ep-quiet-lake-bhkc5p73.c-10.eu-central-1.aws.neon.tech";
const READY_URL = "https://ductura-staging.vercel.app/api/v1/ready";
const READY_TIMEOUT_S = 240;
const mb = (bytes: string) => (Number(bytes) / 1048576).toFixed(1) + " MB";

/**
 * The target of a pasted Neon URL, or an error text without the URL. Only the
 * direct address of the demo project is accepted; the query is replaced
 * (release:migrate takes sslmode alone, Neon adds channel_binding).
 */
export function targetOf(text: string, name: string, host = HOST, sslmode = "require") {
  const database = databaseNamed(name);
  const split = splitPassword(text.trim());
  if (split === null) return "to nije valjan URL";
  const url = new URL(split.url);
  if (!["postgres:", "postgresql:"].includes(url.protocol)) return "to nije postgresql:// URL";
  if (url.host.includes("-pooler."))
    return "to je pooled adresa; u Neonu isključi „Connection pooling” i kopiraj ponovno";
  if (url.host !== host) return "adresa nije demo projekt na Neonu";
  if (url.pathname !== "/" + database.database)
    return "baza u URL-u mora biti " + database.database;
  if (url.username === "" || split.password === undefined) return "nedostaje korisnik ili lozinka";
  if (url.username.startsWith("ductura_stg_"))
    return "to je prijava aplikacije, treba vlasnik baze";
  url.search = "?sslmode=" + sslmode;
  const migrate = new URL(url);
  migrate.searchParams.append("role", database.migrator);
  return { database, url: url.href, password: split.password, migrateUrl: migrate.href };
}

/** Reads one line from a terminal without showing it. */
export function readHidden(question: string, input = process.stdin, output = process.stdout) {
  return new Promise<string>((done, fail) => {
    output.write(question);
    const decoder = new StringDecoder("utf8");
    let line = "";
    const finish = (error?: Error) => {
      input.off("data", onData);
      input.setRawMode(false);
      input.pause();
      output.write("\n");
      if (error) fail(error);
      else done(line);
    };
    const onData = (chunk: Buffer) => {
      // Terminals may wrap a paste in ESC[200~ and ESC[201~.
      for (const char of decoder.write(chunk).replaceAll(/\x1b\[20[01]~/g, "")) {
        if (char === "\r" || char === "\n") return finish();
        if (char === "\x03") return finish(Error("prekinuto"));
        if (char === "\x7f" || char === "\b") line = line.slice(0, -1);
        else if (char >= " ") line += char;
      }
    };
    input.setRawMode(true);
    input.on("data", onData);
    input.resume();
  });
}

async function readVisible(question: string) {
  const { createInterface } = await import("node:readline/promises");
  const lines = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await lines.question(question)).trim();
  } finally {
    lines.close();
  }
}

/** Directory of psql and pg_dump: the variable, PATH, or the usual Windows place. */
function pgBinDir(env: Env) {
  const has = (dir: string) => ["psql", "psql.exe"].some((file) => existsSync(join(dir, file)));
  if (env.DUCTURA_PG_BIN_DIR) return env.DUCTURA_PG_BIN_DIR;
  const inPath = (env.PATH ?? env.Path ?? "").split(delimiter).find((dir) => dir && has(dir));
  if (inPath) return inPath;
  return [18, 17, 16].map((v) => `C:/Program Files/PostgreSQL/${v}/bin`).find(has);
}

/** What the database says about itself, and the plan against this checkout. */
async function stateOf(
  target: Target,
  launch: Launch,
  bin: string,
): Promise<Ready | { problem: string }> {
  const facts = await runPsql(launch, bin, target, [
    `SELECT pg_catalog.json_build_object(
       'server', pg_catalog.current_setting('server_version_num')::int / 10000,
       'bytes', (SELECT pg_catalog.sum(pg_catalog.pg_database_size(d.oid))::text
                   FROM pg_catalog.pg_database d
                  WHERE pg_catalog.has_database_privilege(d.oid, 'CONNECT')),
       'set', pg_catalog.pg_has_role(current_user, '${target.database.migrator}', 'SET'),
       'admin', pg_catalog.pg_has_role(current_user, '${target.database.migrator}', 'MEMBER WITH ADMIN OPTION'),
       'groups', (SELECT pg_catalog.count(*)::int FROM pg_catalog.pg_roles g
                   WHERE g.rolname IN ('ductus_identity', 'ductus_evidence')
                     AND pg_catalog.pg_has_role('${target.database.migrator}', g.oid, 'SET')),
       'foreign', (SELECT pg_catalog.count(*)::int FROM pg_catalog.pg_class c
                     JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                    WHERE c.relkind IN ('r', 'p') AND c.relowner = r.oid
                      AND n.nspname IN ('identity', 'institution', 'evidence', 'collaboration', 'audit',
                        'app', 'settings', 'assistant', 'declaration', 'pgboss', 'legal')),
       'dump', r.rolsuper OR (r.rolbypassrls AND pg_catalog.pg_has_role(current_user, 'pg_read_all_data', 'USAGE')))
     FROM pg_catalog.pg_roles r WHERE r.rolname = current_user`,
  ]);
  if (facts.code !== 0) {
    // The server's own words name roles and hosts, never the password.
    const role = /role "[a-z_]+" does not exist/.exec(facts.stderr)?.[0];
    return { problem: role ?? "spajanje nije uspjelo (URL, lozinka ili mreža)" };
  }
  const fact: Facts = JSON.parse(facts.stdout);
  const { migrator } = target.database;
  if (!fact.set)
    return {
      ...fact,
      problem:
        `vlasnik ne smije preuzeti ${migrator}; ` +
        (fact.admin
          ? `u Neon SQL Editoru pokreni: GRANT ${migrator} TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;`
          : "javi orkestratoru"),
    };
  if (target.database.name === "main" && fact.groups !== 2)
    return { ...fact, problem: `${migrator} ne smije preuzeti ductus_identity i ductus_evidence` };
  if (fact.foreign > 0)
    return { ...fact, problem: `${fact.foreign} tablica pripada prijavi, a ne ulogama Ducture` };
  const ledger = await runPsql(launch, bin, target, [
    `SET ROLE "${target.database.migrator}"`,
    "SELECT version FROM public.schema_migrations ORDER BY version",
  ]);
  if (ledger.code !== 0) return { ...fact, problem: "schema_migrations se ne može pročitati" };
  const applied = ledger.stdout.split(/\r?\n/).filter(Boolean);
  const plan = planRelease(
    readMigrations(join(ROOT, target.database.migrationsDir)),
    readFileSync(join(ROOT, target.database.ledger), "utf8"),
    applied,
    target.database,
  );
  return plan.ok
    ? { ...fact, plan, top: applied.at(-1) }
    : { ...fact, problem: `${plan.problem} ${plan.details.slice(0, 5).join(", ")}` };
}

async function toolMajor(launch: Launch, command: string) {
  return new Promise<number | null>((done) => {
    let out = "";
    const child = launch(command, ["--version"], {});
    child.stdout?.on("data", (chunk) => (out += chunk));
    child.once("error", () => done(null));
    child.once("close", () => done(Number(/\) (\d+)/.exec(out)?.[1]) || null));
  });
}

/** `io` and `options` are replaced only by a rehearsal against a local cluster. */
export async function main(
  argv: readonly string[],
  env: Env,
  io: Input = {},
  options: Rehearsal = {},
) {
  const { write = (line) => process.stdout.write(line + "\n") } = io;
  const refuse = (why: string) => (write("STOP: " + why + ". Ništa nije promijenjeno."), 2);
  try {
    requireDemoSource();
  } catch {
    return refuse(DEMO_REFUSAL);
  }
  const { hidden = readHidden, visible = readVisible } = io;
  const { host = HOST, sslmode = "require", readyUrl = READY_URL } = options;
  if (argv.some((arg) => arg !== "--stanje" && arg !== "--bez-pravne"))
    return refuse("dopušteno je samo --stanje i --bez-pravne");
  const onlyState = argv.includes("--stanje");
  if (!onlyState && argv.includes("--bez-pravne")) return refuse("obvezna je provjera obiju baza");
  const names = argv.includes("--bez-pravne") ? ["main"] : ["main", "legal"];
  if (io.hidden === undefined && !process.stdin.isTTY)
    return refuse("pokreni u PowerShell prozoru, ne kroz cjevovod");

  const spawn = processLaunch(env.PATH ?? env.Path);
  // Both backup modes use runMigrateLocked. Reject any unexpected Node entry.
  const launch: Launch = (command, args, vars) => {
    if (command !== process.execPath) return spawn(command, args, vars);
    if (args[0] !== join(ROOT, "scripts/db/migrate-locked.ts")) throw Error(DEMO_REFUSAL);
    return spawn(command, [join(ROOT, "infra/neon-demo/locked.ts"), ...args.slice(1)], vars);
  };
  const bin = pgBinDir(env);
  if (bin === undefined) return refuse("nema psql-a; postavi DUCTURA_PG_BIN_DIR");

  const targets: Target[] = [];
  for (const name of names) {
    const { database } = databaseNamed(name);
    const target = targetOf(
      await hidden(`Vlasnički URL baze ${database} (ne prikazuje se): `),
      name,
      host,
      sslmode,
    );
    if (typeof target === "string") return refuse(`${database}: ${target}`);
    targets.push(target);
  }

  const states: Ready[] = [];
  for (const target of targets) {
    const state = await stateOf(target, launch, bin);
    const { database } = target.database;
    if ("problem" in state) write(`${database}: PROBLEM: ${state.problem}`);
    else {
      states.push(state);
      write(
        `${database}: PostgreSQL ${state.server}, primijenjeno ${state.plan.applied} (vrh ${state.top}), čeka ${state.plan.pending.length}`,
      );
    }
  }
  // Both databases are checked before either is changed.
  const [primary, legal] = states;
  if (!primary || states.length !== targets.length)
    return refuse("provjera stanja baza nije prošla");
  write(`Sve baze projekta zajedno: ${mb(primary.bytes)}`);
  if (onlyState) return 0;
  // A partial migration requires inspection before any further writes.
  if (!legal || !allowedTransition(primary.plan, legal.plan))
    return refuse("stanje baza nije u odobrenom rasponu za API 1.518.0");
  const work = targets.filter((_, index) => (states[index]?.plan.pending.length ?? 0) > 0);
  if (work.length === 0) {
    write("Nema migracija koje čekaju.");
    return 0;
  }

  // The Free service and the databases may be asleep.
  write("Budim probni server i čekam /api/v1/ready (do 4 minute)...");
  if (!(await waitReady(new URL(readyUrl), READY_TIMEOUT_S)))
    return refuse("server ne odgovara 200 na /api/v1/ready");

  write("");
  write(
    "Povratna točka: Neon > projekt > Branches > Create branch, iz grane demo, „Current point in time”,",
  );
  write(
    "ime prije-1518-02fbfbe7, bez automatskog brisanja. Grana pokriva i ductura i ductus_legal.",
  );
  if (
    (await visible("Kad je grana stvorena upiši prije-1518-02fbfbe7: ")) !== "prije-1518-02fbfbe7"
  )
    return refuse("povratna točka nije potvrđena");

  // The encrypted copy of release:migrate needs an owner that row security
  // does not filter and a pg_dump not older than the server.
  let recipient = "";
  const major = await toolMajor(launch, join(bin, "pg_dump"));
  if (!primary.dump) write("Šifrirana kopija se preskače: vlasnik baze nema BYPASSRLS.");
  else if (major === null || major < primary.server)
    write(`Šifrirana kopija se preskače: pg_dump ${major} je stariji od servera.`);
  else
    recipient = await visible(
      "Javni age ključ za dodatnu kopiju (age1..., Enter = samo Neon grana): ",
    );
  if (recipient !== "" && !isAgeRecipient(recipient)) return refuse("to nije javni age ključ");

  if ((await visible("Za početak migracije upiši MIGRIRAJ: ")) !== "MIGRIRAJ")
    return refuse("migracija nije potvrđena");

  for (const target of work) {
    const { name, database } = target.database;
    write(`--- ${database}`);
    let code;
    if (recipient === "") {
      // Both operations take the full release configuration. This branch
      // does not invoke backup and keeps the existing empty recipient.
      const config: ReleaseConfig = {
        ...target,
        pgBinDir: bin,
        readyUrl: new URL(readyUrl),
        readyTimeoutS: READY_TIMEOUT_S,
        directory: env.DUCTURA_BACKUP_DIR || join(homedir(), "ductura-kopije-neon-demo"),
        recipient,
        retentionDays: DEFAULT_RETENTION_DAYS,
      };
      const lock = await holdReleaseLock(config, launch);
      if (!lock.ok) {
        write(`STOP: ${lock.problem}`);
        return 1;
      }
      try {
        code = await runMigrateLocked(config, launch, write);
      } finally {
        await lock.release();
      }
    } else {
      const owner = new URL(target.url);
      owner.password = encodeURIComponent(target.password);
      code = await releaseMigrateMain(
        ["--database", name],
        {
          PATH: env.PATH ?? env.Path,
          [RELEASE_URL_ENV]: owner.href,
          [READY_URL_ENV]: readyUrl,
          [READY_TIMEOUT_ENV]: String(READY_TIMEOUT_S),
          [BACKUP_DIR_ENV]: env.DUCTURA_BACKUP_DIR || join(homedir(), "ductura-kopije-neon-demo"),
          [AGE_RECIPIENT_ENV]: recipient,
          [PG_BIN_DIR_ENV]: bin,
        },
        write,
        launch,
      );
    }
    if (code !== 0) {
      write(
        `STOP: postupak za ${database} nije uspio. Provjeri stanje baza i ne objavljuj na Renderu.`,
      );
      write("Povratna točka je grana prije-1518-02fbfbe7.");
      return 1;
    }
  }

  let done = true;
  for (const target of targets) {
    const state = await stateOf(target, launch, bin);
    done &&= !("problem" in state) && state.plan.pending.length === 0;
    write(
      `${target.database.database}: ${"problem" in state ? state.problem : `primijenjeno ${state.plan.applied} (vrh ${state.top}), čeka ${state.plan.pending.length}`}`,
    );
    if (target === targets.at(-1) && !("problem" in state))
      write(`Sve baze projekta zajedno: ${mb(state.bytes)}`);
  }
  if (!done || !(await waitReady(new URL(readyUrl), READY_TIMEOUT_S))) {
    write("STOP: završna provjera nije prošla. Ne objavljuj na Renderu.");
    return 1;
  }
  write("GOTOVO. Provjeri verzije prije objave na Renderu (README.md).");
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    process.exitCode = await main(process.argv.slice(2), process.env);
  } catch (error) {
    // Never the error itself: it could carry a URL.
    process.stdout.write(
      `STOP: ${error instanceof Error && error.message === "prekinuto" ? "prekinuto" : "neočekivana greška"}.\n`,
    );
    process.exitCode = 1;
  }
}
