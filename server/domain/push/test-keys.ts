// SRV-PUSH: invented key material for the tests of this folder (not a secret of anyone).
import { createECDH } from "node:crypto";

export function makeKeyPair(): { privateKey: Buffer; publicKey: Buffer } {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return { privateKey: ecdh.getPrivateKey(), publicKey: ecdh.getPublicKey() };
}
