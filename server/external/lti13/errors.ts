/**
 * One error class for every refusal of the LTI 1.3 tool side. The code is a
 * closed list that is safe to log; a token, a hint, a `sub` or a URL taken
 * from a platform is never part of the message.
 */
export type Lti13ErrorCode =
  | "registration"
  | "initiation"
  | "state"
  | "token_malformed"
  | "token_algorithm"
  | "token_key"
  | "token_signature"
  | "token_issuer"
  | "token_audience"
  | "token_time"
  | "token_nonce"
  | "deployment"
  | "message_type"
  | "version"
  | "claims"
  | "key_set"
  | "endpoint"
  | "platform_unavailable"
  | "platform_refused"
  | "scope";

export class Lti13Error extends Error {
  // A declared field, not a parameter property: server.ts runs under Node's
  // type stripping, which accepts only erasable syntax.
  readonly code: Lti13ErrorCode;

  constructor(code: Lti13ErrorCode) {
    super(`lti13 refused: ${code}`);
    this.code = code;
    this.name = "Lti13Error";
  }
}
