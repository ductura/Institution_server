import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { createRegistry, type Registry } from "../../server/database/index.ts";
import { evidenceObjectKey, evidenceStorageRef } from "../../server/domain/evidence/index.ts";
import {
  decodeEd25519SignatureBase64Url,
  type SigningKeyProvider,
} from "../../server/external/keys/index.ts";
import { isStagingDeployment } from "../../server/settings/index.ts";
import type { EvidenceIngestDependencies } from "../../server/http/index.ts";

import { requireDemoApi } from "./pin.ts";

type Pool = Pick<ReturnType<Registry["pool"]>, "query">;
type Settings = ReturnType<Parameters<typeof createRegistry>[1]["settings"]>;
type Env = Readonly<Record<string, string | undefined>>;
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const unavailable = { status: "unavailable", reason: "storage_unavailable" } as const;

export function demoSigner(encoded: string): SigningKeyProvider {
  const key = createPrivateKey({
    key: Buffer.from(encoded, "base64url"),
    format: "der",
    type: "pkcs8",
  });
  if (key.asymmetricKeyType !== "ed25519") throw Error("Invalid demo key");
  const pub = createPublicKey(key);
  const der = pub.export({ type: "spki", format: "der" });
  const fingerprint = sha(der);
  const identity = {
    algorithm: "Ed25519",
    keyId: "demo-" + fingerprint.slice(0, 24),
    keyVersion: "spki-sha256-" + fingerprint,
  } as const;
  return {
    async publicVerificationKey() {
      return {
        ok: true,
        value: { ...identity, encoding: "spki-der", keyBase64Url: der.toString("base64url") },
      };
    },
    async sign(bytes) {
      return {
        ok: true,
        value: {
          ...identity,
          signatureEncoding: "raw",
          signatureBase64Url: sign(null, bytes, key).toString("base64url"),
        },
      };
    },
    async verify(bytes, envelope) {
      const signature = decodeEd25519SignatureBase64Url(envelope.signatureBase64Url);
      return {
        ok: true,
        value:
          signature !== null &&
          envelope.algorithm === identity.algorithm &&
          envelope.keyId === identity.keyId &&
          envelope.keyVersion === identity.keyVersion &&
          envelope.signatureEncoding === "raw" &&
          verify(null, bytes, pub, signature),
      };
    },
  };
}

type Payloads = EvidenceIngestDependencies["payloads"] & {
  verifyAll(): Promise<Record<string, string>>;
};
type Address = { institutionId: string; evidencePackageId: string; segmentHash: string };

export function demoStorage(pool: Pool, institution: string): Payloads {
  const path = (a: Address) => (a.institutionId === institution ? evidenceObjectKey(a) : null);
  const ref = (p: readonly string[]) => evidenceStorageRef("neon-demo", p);
  async function get(p: readonly string[]) {
    const result = await pool.query<{ body: Buffer }>(
      "SELECT body FROM demo_store.segment WHERE object_key=$1",
      [p.join("/")],
    );
    return result.rows[0]?.body;
  }
  return {
    async verifyAll() {
      const r = await pool.query(
        "SELECT has_table_privilege(current_user,'demo_store.segment','SELECT') AND has_table_privilege(current_user,'demo_store.segment','INSERT') AND NOT has_table_privilege(current_user,'demo_store.segment','UPDATE, DELETE, TRUNCATE') AS ok",
      );
      return { demo: r.rows[0]?.ok === true ? "verified" : "unavailable" };
    },
    async storageRefFor(a) {
      const p = path(a);
      return p ? { status: "ok", storageRef: ref(p) } : unavailable;
    },
    async putImmutable(a) {
      const p = path(a);
      const body = Buffer.from(a.canonicalPayload, "utf8");
      if (!p || !body.length || body.length > 2097152 || sha(body) !== a.segmentHash)
        return { status: "invalid" };
      try {
        const r = await pool.query(
          "INSERT INTO demo_store.segment(object_key,body) VALUES($1,$2) ON CONFLICT DO NOTHING",
          [p.join("/"), body],
        );
        if (r.rowCount === 1) return { status: "stored", storageRef: ref(p) };
        const old = await get(p);
        if (!old) return unavailable;
        return old.equals(body)
          ? { status: "existing", storageRef: ref(p) }
          : { status: "conflict" };
      } catch {
        return unavailable;
      }
    },
    async readImmutable(a) {
      const p = path(a);
      if (!p) return unavailable;
      try {
        const bytes = await get(p);
        if (!bytes) return { status: "not_found" };
        return sha(bytes) === a.segmentHash ? { status: "found", bytes } : unavailable;
      } catch {
        return unavailable;
      }
    },
    async headImmutable(a) {
      const p = path(a);
      if (!p) return unavailable;
      try {
        const bytes = await get(p);
        if (!bytes) return { status: "absent" };
        return {
          status:
            bytes.length === a.payloadBytes && sha(bytes) === a.segmentHash
              ? "present"
              : "mismatch",
        };
      } catch {
        return unavailable;
      }
    },
  };
}

export function checkDemo(env: Env) {
  requireDemoApi();
  if (
    !isStagingDeployment(env) ||
    env.APP_ORIGIN !== "https://ductura-staging.vercel.app" ||
    env.DUCTUS_AUTH_PROVIDER !== "fake-oidc" ||
    env.OIDC_ISSUER !== "https://ductura-fake-oidc-staging.onrender.com" ||
    env.METRICS_INTERVAL_MS !== "3600000" ||
    env.DUCTUS_EVIDENCE_ASYNC_SIGNING === "1" ||
    Object.keys(env).some(
      (k) =>
        /^(AWS_|DUCTUS_KMS_|EVIDENCE_STORAGE_DOMAINS|DUCTUS_DEV_SIGNING_KEY_FILE)/.test(k) &&
        env[k],
    )
  )
    throw Error("Demo configuration refused");
  const main = "ep-quiet-lake-bhkc5p73.c-10.eu-central-1.aws.neon.tech";
  const logs = "ep-tiny-cloud-bhx3hgfs.c-10.eu-central-1.aws.neon.tech";
  for (const [name, role, host, db] of [
    ["APP_DATABASE_URL", "app", main, "ductura"],
    ["AUTH_DATABASE_URL", "auth", main, "ductura"],
    ["LOGS_DATABASE_URL", "logs", logs, "ductus_logs"],
    ["DEMO_STORE_URL", "store", main, "ductura"],
    ["LEGAL_DATABASE_URL", "legal", main, "ductus_legal"],
  ] as const) {
    const u = URL.parse(env[name] ?? "");
    if (
      !u ||
      u.protocol !== "postgresql:" ||
      u.hostname !== host ||
      u.pathname !== "/" + db ||
      u.username !== "ductura_stg_" + role ||
      !u.password ||
      u.search !== "?sslmode=verify-full" ||
      u.hash ||
      (u.port && u.port !== "5432")
    )
      throw Error("Demo connection refused: " + name);
  }
  if (env.LOGS_READER_DATABASE_URL || env.WORKER_DATABASE_URL || env.RETENTION_DATABASE_URL)
    throw Error("Unexpected database");
}

export function evidenceIngestDependencies(env: Env) {
  checkDemo(env);
  const institution = env.DEMO_INSTITUTION_ID;
  if (!institution || !env.DEMO_ED25519_PKCS8) throw Error("Missing demo configuration");
  const signer = demoSigner(env.DEMO_ED25519_PKCS8);
  const registry = createRegistry(
    { APP_DATABASE_URL: env.DEMO_STORE_URL },
    {
      settings: (connectionString) => {
        const settings: Settings = {
          connectionString,
          connectionTimeoutMillis: 5000,
          idleTimeoutMillis: 5000,
          allowExitOnIdle: true,
        };
        settings.statement_timeout = 4000;
        return settings;
      },
    },
  );
  return { signer, payloads: demoStorage(registry.pool("main"), institution), asyncSigning: false };
}
