import { Schema } from "effect";

export const exitCodes = {
  USAGE: 2,
  INVALID_INPUT: 2,
  EXECUTION_REQUIRED: 2,
  MISSING_API_KEY: 3,
  READ_ONLY: 3,
  AUTHENTICATION_FAILED: 3,
  PERMISSION_DENIED: 3,
  RATE_LIMITED: 4,
  API_ERROR: 5,
  NETWORK_ERROR: 6,
  TIMEOUT: 6,
  INVALID_RESPONSE: 6,
  UPDATE_FAILED: 6,
  UPDATE_IN_PROGRESS: 6,
  UNSUPPORTED_INSTALLATION: 2,
  SKILL_INSTALL_FAILED: 1,
  OUTCOME_UNKNOWN: 7,
  INTERNAL_ERROR: 1
} as const;

export class CliError extends Schema.TaggedError<CliError>()("CliError", {
  code: Schema.Literals(Object.keys(exitCodes) as Array<keyof typeof exitCodes>),
  message: Schema.String,
  details: Schema.optionalKey(Schema.Unknown)
}) {}
