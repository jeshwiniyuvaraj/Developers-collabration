import type { ErrorRequestHandler } from "express";

export class HttpError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const invalid = (message = "Check the submitted fields.") =>
  new HttpError(400, "VALIDATION_ERROR", message);
export const unauthenticated = () =>
  new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue.");
export const csrfRejected = () =>
  new HttpError(
    403,
    "CSRF_REJECTED",
    "This request could not be verified. Reload and try again.",
  );
export const unavailable = (
  message = "This service is temporarily unavailable.",
) => new HttpError(503, "SERVICE_UNAVAILABLE", message);
export const profileMissing = () =>
  new HttpError(404, "PROFILE_NOT_FOUND", "This profile is unavailable.");
export const invalidToken = () =>
  new HttpError(
    400,
    "TOKEN_INVALID_OR_EXPIRED",
    "This link is invalid or expired. Request a new link.",
  );
export const rateLimited = () =>
  new HttpError(429, "RATE_LIMITED", "Too many requests. Try again shortly.");

export const errors: ErrorRequestHandler = (
  cause: unknown,
  _request,
  response,
  next,
) => {
  if (response.headersSent) {
    next(new Error("Response terminated"));
    return;
  }
  let error = new HttpError(500, "INTERNAL_ERROR", "Something went wrong.");
  if (cause instanceof HttpError) error = cause;
  else if (typeof cause === "object" && cause !== null) {
    if ("status" in cause && [400, 413, 415].includes(Number(cause.status)))
      error = invalid("Send valid JSON within the allowed size.");
    if (
      "code" in cause &&
      typeof cause.code === "string" &&
      /^(08[A-Z0-9]{3}|57P0[123]|53300|ECONNREFUSED|ECONNRESET|ETIMEDOUT|57014|55P03|40P01|40001)$/.test(
        cause.code,
      )
    )
      error = unavailable();
    if (
      cause instanceof Error &&
      [
        "timeout exceeded when trying to connect",
        "Connection terminated due to connection timeout",
      ].includes(cause.message)
    )
      error = unavailable();
  }
  if (error.status === 429 && !response.hasHeader("Retry-After"))
    response.setHeader("Retry-After", "1");
  response.locals.outcome = error.code;
  response.status(error.status).json({
    success: false,
    error: { code: error.code, message: error.message },
  });
};
