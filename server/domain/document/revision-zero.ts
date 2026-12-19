import {
  DOCUMENT_SCHEMA_VERSION,
  DOCUMENT_SCHEMA_VERSION_V2,
  DOCUMENT_SCHEMA_VERSION_V3,
  DOCUMENT_SCHEMA_VERSION_V4,
  DOCUMENT_SCHEMA_VERSION_V5,
  newNodeId,
  paragraphNode,
  type CanonicalDocument,
  type CanonicalDocumentV2,
  type CanonicalDocumentV3,
  type CanonicalDocumentV4,
  type CanonicalDocumentV5,
  type NodeId,
} from "./schema.ts";

/**
 * Revision 0 of every work (docs/BACKEND.md 4.10 t. 3): the editor's empty
 * document, one empty paragraph. Its node id is fixed rather than random, so
 * every new work starts from the same bytes and the same hash, which
 * `app.open_student_work` stores and the reconstruction at submission (B-12)
 * starts from. Changing any of the three values below changes D-98 addendum
 * (b) and is a question for the owner.
 */
export const REVISION_ZERO_NODE_ID: NodeId = newNodeId(
  () => "00000000-0000-4000-8000-000000000000",
);

export function revisionZeroDocument(): CanonicalDocument {
  return {
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    nodes: [paragraphNode(REVISION_ZERO_NODE_ID)],
  };
}

/** Exact JCS text (RFC 8785) of revision 0; its UTF-8 bytes are stored. */
export const REVISION_ZERO_JCS =
  '{"nodes":[{"children":[],"id":"00000000-0000-4000-8000-000000000000","type":"paragraph"}],"schemaVersion":1}';

/** SHA-256 of the UTF-8 bytes of `REVISION_ZERO_JCS`, lowercase hex. */
export const REVISION_ZERO_SHA256 =
  "a102ced8a59b446a86c135c8d87d3ddf9f889e4ac93bcbc1857cd7c2c73ad14b";

/**
 * Revision 0 of a work of document v2 (docs/contracts/document-schema-v2.md
 * §6): the same empty paragraph with the same fixed id, and no sources. The
 * v1 constants above stay as they are and keep serving every v1 work.
 */
export function revisionZeroDocumentV2(): CanonicalDocumentV2 {
  return {
    schemaVersion: DOCUMENT_SCHEMA_VERSION_V2,
    nodes: [paragraphNode(REVISION_ZERO_NODE_ID)],
    sources: [],
  };
}

/** Exact JCS text (RFC 8785) of the v2 revision 0; its UTF-8 bytes are stored. */
export const REVISION_ZERO_V2_JCS =
  '{"nodes":[{"children":[],"id":"00000000-0000-4000-8000-000000000000","type":"paragraph"}],"schemaVersion":2,"sources":[]}';

/**
 * SHA-256 of the UTF-8 bytes of `REVISION_ZERO_V2_JCS`, lowercase hex. Taken
 * from the golden vector, computed outside this code, never recomputed here.
 */
export const REVISION_ZERO_V2_SHA256 =
  "8f8aa5047daa07e8d68f4952aa70ab3c671eccdf6191bfaf6dcba591735f2618";

/**
 * Revision 0 of a work of document v3 (docs/contracts/document-schema-v3.md
 * §6): the v2 revision 0 with `schemaVersion: 3`. No work is opened with it
 * yet; the database step that does comes after SRV-7A (contract v3 §7).
 */
export function revisionZeroDocumentV3(): CanonicalDocumentV3 {
  return {
    schemaVersion: DOCUMENT_SCHEMA_VERSION_V3,
    nodes: [paragraphNode(REVISION_ZERO_NODE_ID)],
    sources: [],
  };
}

/** Exact JCS text (RFC 8785) of the v3 revision 0. */
export const REVISION_ZERO_V3_JCS =
  '{"nodes":[{"children":[],"id":"00000000-0000-4000-8000-000000000000","type":"paragraph"}],"schemaVersion":3,"sources":[]}';

/**
 * SHA-256 of the UTF-8 bytes of `REVISION_ZERO_V3_JCS`, lowercase hex, as the
 * contract writes it (computed with `sha256sum`), never recomputed here.
 */
export const REVISION_ZERO_V3_SHA256 =
  "b6d1831785f40ae90b5a44a70d28b401913eecd347f02961f14874734fcd9141";

/**
 * Revision 0 of a work of document v4 (docs/contracts/document-schema-v4.md
 * §10): the v3 revision 0 with `schemaVersion: 4` and no `cover`. No work is
 * opened with it yet.
 */
export function revisionZeroDocumentV4(): CanonicalDocumentV4 {
  return {
    schemaVersion: DOCUMENT_SCHEMA_VERSION_V4,
    nodes: [{ type: "paragraph", id: REVISION_ZERO_NODE_ID, children: [] }],
    sources: [],
  };
}

/** Exact JCS text (RFC 8785) of the v4 revision 0. */
export const REVISION_ZERO_V4_JCS =
  '{"nodes":[{"children":[],"id":"00000000-0000-4000-8000-000000000000","type":"paragraph"}],"schemaVersion":4,"sources":[]}';

/**
 * SHA-256 of the UTF-8 bytes of `REVISION_ZERO_V4_JCS`, lowercase hex, as the
 * contract writes it (computed with `sha256sum`), never recomputed here.
 */
export const REVISION_ZERO_V4_SHA256 =
  "52da86d9b1344b46cf3028d3cf891bbc78a70a860b4c4e481c792a77b66557d5";

/**
 * Revision 0 of a work of document v5 (docs/contracts/document-schema-v5.md
 * §10): the v4 revision 0 with `schemaVersion: 5`. No work is opened with it
 * yet; a v4 work stays v4.
 */
export function revisionZeroDocumentV5(): CanonicalDocumentV5 {
  return {
    schemaVersion: DOCUMENT_SCHEMA_VERSION_V5,
    nodes: [{ type: "paragraph", id: REVISION_ZERO_NODE_ID, children: [] }],
    sources: [],
  };
}

/** Exact JCS text (RFC 8785) of the v5 revision 0. */
export const REVISION_ZERO_V5_JCS =
  '{"nodes":[{"children":[],"id":"00000000-0000-4000-8000-000000000000","type":"paragraph"}],"schemaVersion":5,"sources":[]}';

/**
 * SHA-256 of the UTF-8 bytes of `REVISION_ZERO_V5_JCS`, lowercase hex, as the
 * contract writes it (computed with `sha256sum`), never recomputed here.
 */
export const REVISION_ZERO_V5_SHA256 =
  "f13ed1c53be800bd11a7d111e386241e95aa31220a9b62d9a5d967899d360cba";
