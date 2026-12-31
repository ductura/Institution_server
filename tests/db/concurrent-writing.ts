// IP-1 (ductura/.github, docs/plan/reprodukcija-i-editor/ISTODOBNO-PISANJE.md): how several
// members writing one work at once behave on the real commit path and a real database.
// A trial, not a feature: nothing of the product imports it. Invented people and text only.
//
// The writers run in real time. Each one types in a paragraph of their own, closes a segment
// over the last confirmed document every `send` ms, and on `stale_base` reads what the others
// saved, builds the segment again and retries. How moved changes merge in one paragraph is
// measured in the editor (web, packages/editor-core/src/editor/collab-trial.test.ts).
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { cpus } from "node:os";
import { parseArgs } from "node:util";

import pg from "pg";

import {
  createEvidenceCommitHistory,
  createEvidenceCommitter,
  createWithActor,
  createWorkOpener,
} from "../../server/database/index.ts";
import {
  canonicalizeJcs,
  EDIT_STEP_FORMAT_V4,
  EVIDENCE_CANONICALIZATION_V2,
  EVIDENCE_HASH_ALGORITHM_V2,
  EVIDENCE_SEGMENT_SCHEMA_V2,
  type EvidenceSegment,
  type JcsJsonValue,
  revisionZeroDocumentV4,
  sha256WebCrypto,
} from "../../server/domain/index.ts";
import { createEvidenceService } from "../../server/evidence/index.ts";
import {
  createEditStepsV4Replayer,
  InMemoryEvidencePayloadStore,
} from "../../server/external/storage/index.ts";
import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

const { values } = parseArgs({
  options: {
    writers: { type: "string", default: "4" },
    teams: { type: "string", default: "1" },
    pages: { type: "string", default: "5" },
    seconds: { type: "string", default: "30" },
    send: { type: "string", default: "1000" },
    poll: { type: "string", default: "1000" },
    /** One network trip there and back, added to every request. */
    trip: { type: "string", default: "40" },
    /** How long the signing service takes to answer. */
    sign: { type: "string", default: "20" },
    /** Of a hundred answers, how many never reach the member, who then sends the same bytes again. */
    lose: { type: "string", default: "0" },
    /** 1: in the trial's own database a save takes the assignment's lock alone, as it did before IP-7. */
    exclusive: { type: "string", default: "0" },
  },
});
const option = (name: keyof typeof values) => {
  const value = Number(values[name]);
  if (!Number.isSafeInteger(value) || value < 0)
    throw new Error(`--${name} must be a whole number`);
  return value;
};
const plan = {
  writers: option("writers"),
  teams: option("teams"),
  pages: option("pages"),
  seconds: option("seconds"),
  send: option("send"),
  poll: option("poll"),
  trip: option("trip"),
  sign: option("sign"),
  lose: option("lose"),
  exclusive: option("exclusive"),
};
if (plan.writers < 1 || plan.writers > 6) throw new Error("a team has 1 to 6 members");

const LETTERS_PER_SECOND = 6;
// Invented words from syllables: one repeated sentence would compress far better than real prose.
const SYLLABLES =
  "ba če di fo gu ha je ki lo mu na pe ri so šta tu va zi žo dra gle kri plo sva tre "
    .trim()
    .split(" ");
let spoken = 7;
const next = (below: number) => (spoken = (spoken * 48271) % 2147483647) % below;
const word = () =>
  Array.from({ length: 1 + next(4) }, () => SYLLABLES[next(SYLLABLES.length)]).join("");
/** One paragraph of 100 words. */
const prose = () => `${Array.from({ length: 100 }, word).join(" ")}.`;
const ASSIGNMENT = "00000000-0000-4000-8000-0000000000a1";
const ENCODER = new TextEncoder();
const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const share = (list: readonly number[], part: number) =>
  Math.round([...list].sort((a, b) => a - b)[Math.floor(list.length * part)] ?? 0);

// The trial makes and drops a database of its own, copied from an empty migrated one.
const adminUrl = requireLoopbackDatabaseUrl(
  process.env.COLLAB_ADMIN_URL ?? "",
  "COLLAB_ADMIN_URL: superuser URL of a migrated database on this machine",
);
const template = new URL(adminUrl).pathname.slice(1);
const database = `pokus_${randomUUID().slice(0, 8)}`;
const urlOf = (name: string, user?: [string, string]) => {
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  if (user) [url.username, url.password] = user;
  return url.toString();
};
const root = new pg.Client({ connectionString: urlOf("postgres") });
await root.connect();
await root.query(`CREATE DATABASE ${database} TEMPLATE ${template}`);
const admin = new pg.Client({ connectionString: urlOf(database) });
await admin.connect();

const DOMAIN = "00000000-0000-4000-8000-0000000000d1";
const KEY_ID = "kljuc-izmisljeni-pokus";
// A key of this run only; the signing service is stood in for by `--sign`.
const pair = generateKeyPairSync("ed25519");
const signer = {
  keyBase64Url: pair.publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
  async sign(message: Uint8Array) {
    await wait(plan.sign);
    return {
      ok: true as const,
      value: {
        algorithm: "Ed25519" as const,
        keyId: KEY_ID,
        keyVersion: "1",
        signatureEncoding: "raw" as const,
        signatureBase64Url: sign(null, message, pair.privateKey).toString("base64url"),
      },
    };
  },
};
const tokenOf = (team: number, member: number) =>
  `pokus${String(team).padStart(3, "0")}${member}`.padEnd(43, "x");

/** The invented institution of the pgTAP tests, and teams of invented students with one document each. */
async function seed(): Promise<void> {
  const fixture = new URL("../../db/main/tests/fixtures/institution.inc", import.meta.url);
  await admin.query("BEGIN");
  await admin.query(readFileSync(fixture, "utf8"));
  await admin.query(
    `INSERT INTO evidence.domain (id, institution_id, region) VALUES ($1, pg_temp.id('fak_a'), 'eu-central-1')`,
    [DOMAIN],
  );
  await admin.query(
    `INSERT INTO evidence.signing_key (key_id, key_version, evidence_domain_id, institution_id,
       purpose, algorithm, key_base64url, valid_from)
     VALUES ('${KEY_ID}', '1', $1, pg_temp.id('fak_a'), 'receipt', 'Ed25519', $2,
       date_trunc('minute', now()) - interval '1 day')`,
    [DOMAIN, signer.keyBase64Url],
  );
  await admin.query(
    `INSERT INTO institution.assignment_team_setting
       (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
     VALUES (pg_temp.id('fak_a'), $1, true, 2, 6, 'student_choice', 'shared_document', pg_temp.id('vesna'))`,
    [ASSIGNMENT],
  );
  for (let team = 0; team < plan.teams; team++) {
    for (let member = 0; member < plan.writers; member++) {
      const id = randomUUID();
      const name = `pokus-${team}-${member}`;
      await admin.query(
        `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
         VALUES ($1, pg_temp.id('fak_a'), 'https://issuer.test', $2, $2 || '@a.example')`,
        [id, name],
      );
      await admin.query(
        "INSERT INTO identity.student_affiliation (user_id, institution_id) VALUES ($1, pg_temp.id('fak_a'))",
        [id],
      );
      await admin.query(
        `INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
         VALUES (sha256(convert_to($2, 'UTF8')), $1, pg_temp.id('fak_a'), now() + interval '3 hours')`,
        [id, tokenOf(team, member)],
      );
      await admin.query(
        `INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
         VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), $1, 'student')`,
        [id],
      );
      await admin.query(
        `INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
         VALUES ($1, 2, $2, pg_temp.id('fak_a'))`,
        [ASSIGNMENT, id],
      );
    }
  }
  await admin.query("COMMIT");
}
/** The order before IP-7, to compare with: the teams of one assignment save one after another. */
async function saveOneTeamAtATime(): Promise<void> {
  await admin.query(
    `CREATE OR REPLACE FUNCTION institution.work_team_lock_shared(p_assignment_id uuid) RETURNS void
     LANGUAGE sql VOLATILE SET search_path = ''
     AS $$ SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('work_team:' || p_assignment_id, 0)) $$`,
  );
}

const pool = new pg.Pool({
  connectionString: urlOf(database, ["ductus_app_local", "ductus-app-local-only"]),
  max: 10,
});
const withActor = createWithActor(pool);
const payloads = new InMemoryEvidencePayloadStore();
const replayer = createEditStepsV4Replayer();
type Doc = ReturnType<typeof replayer.load>;
const service = createEvidenceService({
  committer: createEvidenceCommitter(withActor, signer),
  payloads,
  history: createEvidenceCommitHistory(withActor),
  textReplayerOf: (version) => (version === 4 ? replayer : null),
});

const seen: number[] = [];
const commits: number[] = [];
const cost = { lost: 0, stale: 0, saved: 0, bytes: 0, refused: new Map<string, number>() };

type Work = {
  team: number;
  documentId: string;
  evidenceProfileId: string;
  /** Segments as saved, and when each letter in them was typed; a member reads only what the database lists. */
  saved: Map<string, { segment: EvidenceSegment; typedAt: number[]; author: number }>;
};

class Writer {
  private doc: Doc;
  private hash: string;
  private revision = 0;
  private head: string | null = null;
  private sequence = 0;
  private waiting: { letter: string; at: number }[] = [];

  private readonly work: Work;
  private readonly member: number;

  constructor(work: Work, member: number, start: { doc: Doc; hash: string }) {
    this.work = work;
    this.member = member;
    this.doc = start.doc;
    this.hash = start.hash;
  }
  private get token() {
    return tokenOf(this.work.team, this.member);
  }
  typed = 0;
  /** Characters of the whole work as this member holds it. */
  get length() {
    return this.doc.doc.textContent.length;
  }
  type(letter: string) {
    this.typed += 1;
    this.waiting.push({ letter, at: Date.now() });
  }
  get idle() {
    return this.waiting.length === 0;
  }
  get documentHash() {
    return this.hash;
  }

  private async offer(steps: JcsJsonValue[], letters: { at: number }[]): Promise<string> {
    const event = {
      sequence: this.sequence + 1,
      source: "editor",
      steps,
      touchedNodeIds: [] as string[],
      beforeDocumentHash: this.hash,
      afterDocumentHash: "",
    };
    const after = replayer.apply(this.doc, event as never);
    const canonical = replayer.toCanonical(after);
    const document = canonicalizeJcs(canonical);
    event.afterDocumentHash = await sha256WebCrypto(document);
    const nodes = (canonical as { nodes: { id: string }[] }).nodes;
    event.touchedNodeIds =
      letters.length > 0 ? [nodes[this.paragraph(after)]!.id] : nodes.map(({ id }) => id).sort();
    const minute = new Date(Math.floor(Date.now() / 60_000) * 60_000).toISOString();
    const segment = {
      evidenceSchema: EVIDENCE_SEGMENT_SCHEMA_V2,
      canonicalization: EVIDENCE_CANONICALIZATION_V2,
      hashAlgorithm: EVIDENCE_HASH_ALGORITHM_V2,
      documentId: this.work.documentId,
      sessionId: `sesija-${this.work.team}-${this.member}`,
      segmentId: randomUUID(),
      sequenceFrom: this.sequence + 1,
      sequenceTo: this.sequence + 1,
      observedStartedAt: minute,
      observedEndedAt: minute,
      initialDocumentHash: this.hash,
      finalDocumentHash: event.afterDocumentHash,
      predecessorSegmentHash: this.head,
      events: [event],
      captureContext: { editorModel: "prosemirror", transactionFormat: EDIT_STEP_FORMAT_V4 },
      evidenceProfileId: this.work.evidenceProfileId,
    };
    const text = canonicalizeJcs(segment as unknown as JcsJsonValue);
    const bytes = ENCODER.encode(text);
    const segmentHash = await sha256WebCrypto(text);
    this.work.saved.set(segmentHash, {
      segment: segment as unknown as EvidenceSegment,
      typedAt: letters.map(({ at }) => at),
      author: this.member,
    });
    const started = performance.now();
    await wait(plan.trip);
    const request = {
      documentId: this.work.documentId,
      clientTransactionId: randomUUID(),
      baseRevision: this.revision,
      segment: bytes,
      document: ENCODER.encode(document),
    };
    let answer = await service.commit(this.token, request);
    commits.push(performance.now() - started);
    if (answer.status === "committed" && letters.length > 0 && Math.random() * 100 < plan.lose) {
      // The others go on meanwhile; the same bytes must meet the same acceptance, never a second one.
      cost.lost += 1;
      await wait(500);
      const again = await service.commit(this.token, request);
      if (again.status !== "duplicate" || again.revision !== this.revision + 1) {
        throw new Error(`a repeated request answered ${again.status}`);
      }
      answer = { ...again, status: "committed" };
    }
    if (answer.status !== "committed") return answer.status;
    cost.saved += 1;
    cost.bytes += bytes.byteLength;
    this.doc = after;
    this.hash = event.afterDocumentHash;
    this.head = segmentHash;
    this.sequence += 1;
    this.revision += 1;
    return "committed";
  }

  /** The first text of the work: about 300 words on a page, in three paragraphs. */
  async open(): Promise<void> {
    const count = Math.max(plan.pages * 3, plan.writers + 1);
    const block = (text: string) => ({
      type: "paragraph",
      attrs: { nodeId: null, variantGroup: null },
      content: [{ type: "text", text }],
    });
    const texts = Array.from({ length: count }, prose);
    const steps: JcsJsonValue[] = [
      { stepType: "replace", from: 2, to: 2, slice: { content: texts.map(block) } },
    ];
    let pos = 2;
    for (const text of texts) {
      steps.push({ stepType: "attr", pos, attr: "nodeId", value: randomUUID() });
      pos += text.length + 2;
    }
    const status = await this.offer(steps, []);
    if (status !== "committed") throw new Error(`the first text was not saved: ${status}`);
  }

  private paragraph(doc: Doc): number {
    return 1 + Math.floor(((doc.doc.childCount - 1) * this.member) / plan.writers);
  }

  /** Sends what waits; reads the others and tries again as long as someone was faster. */
  async send(): Promise<void> {
    while (this.waiting.length > 0) {
      const letters = [...this.waiting];
      let end = 0;
      for (let i = 0; i <= this.paragraph(this.doc); i++) end += this.doc.doc.child(i).nodeSize;
      const steps = letters.map(({ letter }, i) => ({
        stepType: "replace",
        from: end - 1 + i,
        to: end - 1 + i,
        slice: { content: [{ type: "text", text: letter }] },
      }));
      const status = await this.offer(steps, letters);
      if (status === "committed") {
        this.waiting.splice(0, letters.length);
        return;
      }
      if (status === "stale_base") cost.stale += 1;
      else cost.refused.set(status, (cost.refused.get(status) ?? 0) + 1);
      await this.read();
    }
  }

  /** What the others saved after our revision, read from the database as this member. */
  async read(): Promise<void> {
    await wait(plan.trip);
    const { rows } = await withActor(this.token, (tx) =>
      tx.query<{ segmentHash: string }>(
        'SELECT segment_hash AS "segmentHash" FROM evidence.segment WHERE document_id = $1 AND sequence_from > $2 ORDER BY sequence_from',
        [this.work.documentId, this.sequence],
      ),
    );
    for (const { segmentHash } of rows) {
      const { segment, typedAt, author } = this.work.saved.get(segmentHash)!;
      if (segment.sequenceFrom !== this.sequence + 1) throw new Error("a gap in what was read");
      for (const event of segment.events) this.doc = replayer.apply(this.doc, event);
      this.hash = segment.finalDocumentHash;
      this.head = segmentHash;
      this.sequence = segment.sequenceTo;
      this.revision += 1;
      if (author !== this.member) for (const at of typedAt) seen.push(Date.now() - at);
    }
  }

  /** The document this member holds hashes to what the chain says. */
  async exact(): Promise<boolean> {
    return (await sha256WebCrypto(canonicalizeJcs(replayer.toCanonical(this.doc)))) === this.hash;
  }
}

try {
  await seed();
  const zero = replayer.load(revisionZeroDocumentV4() as unknown as JcsJsonValue);
  const teams: Writer[][] = [];
  for (let team = 0; team < plan.teams; team++) {
    await withActor(tokenOf(team, 0), (tx) =>
      tx.query("SELECT 1 FROM app.team_action($1, 'create', NULL)", [ASSIGNMENT]),
    );
    const { rows } = await admin.query<{ teamId: string }>(
      'SELECT team_id AS "teamId" FROM institution.work_team_members_now($1) m JOIN identity.user_account u ON u.id = m.student_id WHERE u.oidc_subject = $2',
      [ASSIGNMENT, `pokus-${team}-0`],
    );
    for (let member = 1; member < plan.writers; member++) {
      await withActor(tokenOf(team, member), (tx) =>
        tx.query("SELECT 1 FROM app.team_action($1, 'join', $2)", [ASSIGNMENT, rows[0]!.teamId]),
      );
    }
    const opened = await createWorkOpener(withActor).openWork(
      tokenOf(team, 0),
      ASSIGNMENT,
      true,
      4,
    );
    if (!opened.ok) throw new Error(opened.error.code);
    const { documentId, documentHash, evidenceProfileId } = opened.value;
    const work: Work = { team, documentId, evidenceProfileId, saved: new Map() };
    const writers = Array.from(
      { length: plan.writers },
      (_, member) => new Writer(work, member, { doc: zero, hash: documentHash }),
    );
    await writers[0]!.open();
    for (const writer of writers) await writer.read();
    teams.push(writers);
  }
  if (plan.exclusive === 1) await saveOneTeamAtATime();
  const lengths = teams.map(([writer]) => writer!.length);
  seen.length = commits.length = 0;
  cost.saved = cost.bytes = 0;
  const size = async () =>
    Number((await admin.query("SELECT pg_database_size(current_database()) AS size")).rows[0].size);
  const sizeBefore = await size();
  const cpuBefore = process.cpuUsage();
  const startedAt = Date.now();
  const endsAt = startedAt + plan.seconds * 1000;

  await Promise.all(
    teams.flat().map(async (writer, index) => {
      // People do not press keys on the same tick.
      await wait((index * 137) % 1000);
      let typing = true;
      const keys = (async () => {
        for (let i = 0; Date.now() < endsAt; i++) {
          writer.type("vrt i voda "[i % 11]!);
          await wait(1000 / LETTERS_PER_SECOND);
        }
        typing = false;
      })();
      let busy: Promise<void> = Promise.resolve();
      // One request at a time per member: a send and a read share the confirmed document.
      const inTurn = (run: () => Promise<void>) => (busy = busy.then(run));
      const every = async (ms: number, run: () => Promise<void>) => {
        while (typing || !writer.idle) {
          await wait(ms);
          await inTurn(run);
        }
      };
      await Promise.all([
        keys,
        every(plan.send, () => writer.send()),
        every(plan.poll, () => writer.read()),
      ]);
    }),
  );
  const elapsed = (Date.now() - startedAt) / 1000;
  const cpu = process.cpuUsage(cpuBefore);
  await wait(200);
  for (const writers of teams) {
    for (const writer of writers) await writer.read();
    if (new Set(writers.map((writer) => writer.documentHash)).size !== 1)
      throw new Error("the members differ");
    for (const writer of writers)
      if (!(await writer.exact())) throw new Error("a member's document is not the chain's");
  }
  // Every letter typed is in the work once: nothing lost, nothing twice.
  const letters = teams.map((writers) => writers.reduce((sum, writer) => sum + writer.typed, 0));
  const added = teams.map(([writer], i) => writer!.length - lengths[i]!);
  if (letters.some((count, i) => count !== added[i]))
    throw new Error(`typed ${letters}, in the work ${added}`);
  const perHour = (value: number) => Math.round((value / elapsed) * 3600);
  await admin.query("CHECKPOINT");
  const grown = (await size()) - sizeBefore;
  const { rows: biggest } = await admin.query(
    `SELECT relname AS "table", pg_total_relation_size(c.oid) AS bytes FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname NOT LIKE 'pg_%' AND relkind = 'r'
      ORDER BY 2 DESC LIMIT 3`,
  );
  console.log(
    JSON.stringify({
      plan,
      seconds: Math.round(elapsed),
      seenMs: { p50: share(seen, 0.5), p95: share(seen, 0.95), p99: share(seen, 0.99) },
      within2s: Math.round((seen.filter((ms) => ms <= 2000).length / seen.length) * 1000) / 10,
      commitMs: { p50: share(commits, 0.5), p95: share(commits, 0.95) },
      segmentsPerTeamHour: perHour(cost.saved / plan.teams),
      bytesPerSegment: Math.round(cost.bytes / cost.saved),
      stalePerSaved: Math.round((cost.stale / cost.saved) * 100) / 100,
      lostAnswers: cost.lost,
      refused: Object.fromEntries(cost.refused),
      databaseMiBPerTeamHour: Math.round(perHour(grown / plan.teams) / 1024 / 1024),
      biggest: biggest.map(
        (row) => `${row.table} ${Math.round(Number(row.bytes) / 1024 / 1024)} MiB`,
      ),
      nodeCpuShare: Math.round(((cpu.user + cpu.system) / 1e6 / elapsed) * 100) / 100,
      machine: `${cpus().length} × ${cpus()[0]?.model}, Node ${process.version}`,
    }),
  );
} finally {
  await pool.end();
  await admin.end();
  await root.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
  // The fixture makes this role, and roles belong to the whole cluster.
  await root.query("DROP ROLE IF EXISTS ductus_test_stranger");
  await root.end();
}
