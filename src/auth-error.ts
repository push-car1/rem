// Only local stage names cross the diagnostic boundary. Never retain a
// provider body, parser message, account identifier or underlying error.
export type FailureCode =
  | "BROWSER_AUTHORIZATION_FAILED"
  | "CALLBACK_REJECTED"
  | "CLIENT_STORAGE_FAILED"
  | "TOKEN_EXCHANGE_FAILED"
  | "TOKEN_RESPONSE_INVALID"
  | "SIGNING_KEYS_UNAVAILABLE"
  | "IDENTITY_VALIDATION_FAILED"
  | "CREDENTIAL_STORAGE_FAILED"
  | "SIGN_IN_REQUIRED";

export class AuthFailure extends Error {
  readonly code: FailureCode;
  constructor(code: FailureCode) {
    super(code);
    this.code = code;
  }
}
