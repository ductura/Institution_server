// The switch of the similarity check (PODUDARNOST-SRV, D-260). The text of a
// work may leave for the service only in local development with the fake
// identity: the legal opinion (D-55), the DPIA (D-257) and the contract for the
// search of the internet are still open. Turning it on elsewhere is a change of
// this file, never of a setting.
import { isInternalOrigin } from "../../dictation/index.ts";

type Env = Readonly<Record<string, string | undefined>>;

export const SIMILARITY_URL_VARIABLE = "DUCTURA_SIMILARITY_URL";
export const SIMILARITY_SECRET_VARIABLE = "DUCTURA_SIMILARITY_SECRET";
const SECRET_MIN = 32;

export function similarityConfig(env: Env): { origin: string; secret: string } | null {
  const origin = env[SIMILARITY_URL_VARIABLE] ?? "";
  const secret = env[SIMILARITY_SECRET_VARIABLE] ?? "";
  const local = env.NODE_ENV === "development" && env.DUCTUS_AUTH_PROVIDER === "fake-oidc";
  return local && isInternalOrigin(origin) && secret.length >= SECRET_MIN
    ? { origin, secret }
    : null;
}
