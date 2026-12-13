// SRV-PUSH: strict base64url (RFC 4648 §5, no padding) shared by the push files.

const BASE64URL = /^[A-Za-z0-9_-]*$/u;

/** Decodes unpadded base64url strictly; undefined when the text is not canonical. */
export function decodeBase64Url(value: string): Uint8Array | undefined {
  if (!BASE64URL.test(value)) return undefined;
  const bytes = Buffer.from(value, "base64url");
  if (bytes.toString("base64url") !== value) return undefined;
  return new Uint8Array(bytes);
}

export function encodeBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}
