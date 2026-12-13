// SRV-PUSH: invented key material for the tests of this folder (not a secret of anyone).
import { createECDH } from "node:crypto";

export function makeKeyPair(): { privateKey: Buffer; publicKey: Buffer } {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  // getPrivateKey() drops leading zero bytes; a P-256 scalar is always 32 bytes.
  const privateKey = Buffer.concat([Buffer.alloc(32), ecdh.getPrivateKey()]).subarray(-32);
  return { privateKey, publicKey: ecdh.getPublicKey() };
}
