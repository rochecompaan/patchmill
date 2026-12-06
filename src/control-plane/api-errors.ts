import { MAX_ID_LENGTH, type ErrorCode } from "./protocol.ts";

/** An error that the API answers with its code and message. */
export class ApiError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export const invalid = (message: string) =>
  new ApiError("invalid-input", message);

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A non-blank string of at most `maxLength` characters. */
export function id(
  value: unknown,
  name: string,
  maxLength = MAX_ID_LENGTH,
): string {
  if (typeof value !== "string" || !value.trim() || value.length > maxLength)
    throw invalid(
      `${name} must be a non-blank string of at most ${maxLength} characters.`,
    );
  return value;
}
