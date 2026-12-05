import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

// EVID-KLIJENT-PROVJERA-SRV (Ductus#2063): what a client needs to check the
// institution's evidence log itself (RFC 9162 §2.1.3 and §2.1.4, tree of D-93):
// the signed daily checkpoint, the inclusion proof of one receipt digest in
// it, the consistency proof from a tree size the client already holds, and
// the public signing keys. Nothing here is personal: a proof names hashes and
// positions only, and an inclusion proof is answered only to a caller who
// already holds the receipt's digest. The identity and institution come from
// the session only (D-09); every refusal of another institution is the same
// 404 as an unknown digest (C-23).

const END = "(?![\\s\\S])";
const Sha256 = Type.String({ pattern: `^[0-9a-f]{64}${END}` });
const Day = Type.String({ pattern: `^\\d{4}-\\d{2}-\\d{2}${END}` });
const Count = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });

/** The signed daily checkpoint (C2SP signed note) the proofs are against. */
const Checkpoint = closed({
  day: Day,
  // The note exactly as stored: `<origin>\n<tree size>\n<root base64>\n\n— <name> <base64(keyID ‖ sig)>\n`.
  // At most CHECKPOINT_NOTE_MAX_BYTES (server/evidence/daily-root): 4096 + 1 + 16 × 4230.
  note: Type.String({ minLength: 1, maxLength: 71_777 }),
  treeSize: Count,
  rootHash: Sha256,
});

const ERRORS = [
  error(401, "unauthorized"),
  error(403, "forbidden"),
  error(404, "not_found"),
  error(422, "invalid_input"),
  error(503, "unavailable"),
] as const;

export const evidenceLogInclusionGet = defineRoute({
  id: "evidence.log-inclusion.get",
  method: "GET",
  path: "/api/v1/evidence/log/inclusion",
  inventory: "app/api/evidence/log/inclusion/route.ts",
  access: "signed_in",
  summary:
    "The inclusion proof (RFC 9162 §2.1.3) of one receipt digest D (64 lowercase hex) in the signed daily checkpoint of the caller's institution: the checkpoint of `day` (YYYY-MM-DD, a closed UTC day), or without `day` the newest one of the last 8 days. leafIndex and auditPath (leaf side first) prove the leaf SHA-256(0x00 ‖ D) under the note's root and size; the client checks the note's Ed25519 signature with evidence.log-keys.get and takes the size and root from the note, never from this answer. A digest not in that tree, a day without a checkpoint and another institution's log are the same 404. Any query other than digest and an optional day is 422. A read that is not same-origin is 403. 503 when the checkpoint or the log cannot be read, or the log does not give exactly the note's size and root.",
  request: {
    query: closed({ digest: Sha256, day: Type.Optional(Day) }),
  },
  responses: [
    {
      status: 200,
      description: "the proof and the checkpoint it is against",
      body: closed({
        checkpoint: Checkpoint,
        leafIndex: Count,
        auditPath: Type.Array(Sha256, { maxItems: 53 }),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: ERRORS,
});

export const evidenceLogConsistencyGet = defineRoute({
  id: "evidence.log-consistency.get",
  method: "GET",
  path: "/api/v1/evidence/log/consistency",
  inventory: "app/api/evidence/log/consistency/route.ts",
  access: "signed_in",
  summary:
    "The consistency proof (RFC 9162 §2.1.4) from the tree of firstSize leaves, the size of the last checkpoint the client kept, to the signed daily checkpoint of the caller's institution (`day`, or without it the newest of the last 8 days). firstSize 0 and firstSize equal to the checkpoint's size give an empty proof, so firstSize=0 also reads the checkpoint itself. A firstSize larger than the checkpoint's size is 409 conflict: the log as kept by the client cannot be a prefix of it. A day without a checkpoint and another institution are 404. Any query other than firstSize (a whole number) and an optional day is 422. A read that is not same-origin is 403. 503 as for evidence.log-inclusion.get.",
  request: {
    query: closed({
      firstSize: Type.String({ pattern: `^(?:0|[1-9][0-9]{0,15})${END}` }),
      day: Type.Optional(Day),
    }),
  },
  responses: [
    {
      status: 200,
      description: "the proof and the checkpoint it leads to",
      body: closed({
        checkpoint: Checkpoint,
        firstSize: Count,
        proof: Type.Array(Sha256, { maxItems: 106 }),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [...ERRORS, error(409, "conflict")],
});

export const evidenceLogKeysGet = defineRoute({
  id: "evidence.log-keys.get",
  method: "GET",
  path: "/api/v1/evidence/log/keys",
  inventory: "app/api/evidence/log/keys/route.ts",
  access: "signed_in",
  summary:
    "The public keys this server signs with (at most 16), as SPKI DER in unpadded base64url: the receipt key and the key of the daily checkpoint note, whose 4-byte key id the client derives itself from the note's name (C2SP signed note). Only public keys, never a private part or a key of another institution. No query; anything else is 422. A read that is not same-origin is 403. 503 when the keys cannot be read.",
  request: {},
  responses: [
    {
      status: 200,
      description: "the public signing keys",
      body: closed({
        keys: Type.Array(
          closed({
            algorithm: Type.Union([
              Type.Literal("Ed25519"),
              Type.Literal("ECDSA_P256_SHA256"),
              Type.Literal("RSA_PSS_SHA256"),
            ]),
            keyId: Type.String({ minLength: 1, maxLength: 2048 }),
            keyVersion: Type.String({ minLength: 1, maxLength: 256 }),
            encoding: Type.Literal("spki-der"),
            keyBase64Url: Type.String({ pattern: "^[A-Za-z0-9_-]+$", maxLength: 4096 }),
          }),
          { minItems: 1, maxItems: 16 },
        ),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: ERRORS.filter((e) => e.status !== 404),
});

export const evidenceLogRoutes = [
  evidenceLogInclusionGet,
  evidenceLogConsistencyGet,
  evidenceLogKeysGet,
] as const;
