// ARH-R4: the shape of web-copies.json, the golden vectors WEB keeps as copies
// with the SHA-256 of each SRV source. SRV owns the contract; WEB keeps
// web-copies.json byte for byte. manifest.test.ts reads and checks the file.

export type SharedVector = {
  /** Path in ductura/Institution_server, from the repository root. */
  readonly srv: string;
  /** Path of the copy in ductura/Institution_front_web_chrome, from its root. */
  readonly web: string;
  /** SHA-256 hex of the SRV file text with CRLF normalised to LF. */
  readonly sha256: string;
};

export type SharedVectorManifest = {
  readonly about: string;
  readonly owner: string;
  readonly hash: string;
  readonly vectors: readonly SharedVector[];
};
