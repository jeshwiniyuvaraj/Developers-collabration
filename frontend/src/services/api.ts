import { z } from "zod";

const failure = z.object({
  success: z.literal(false),
  error: z.object({ code: z.string(), message: z.string() }),
});
let csrf: string | undefined;
let generation = 0;
let handleExpiry: (() => void) | undefined;

export class ApiError extends Error {
  readonly retryAt: number | undefined;
  constructor(
    public readonly code: string,
    message: string,
    retryAt?: number,
  ) {
    super(message);
    this.retryAt = retryAt;
  }
}

export function onSessionExpired(callback: () => void) {
  handleExpiry = callback;
  return () => {
    if (handleExpiry === callback) handleExpiry = undefined;
  };
}

export function forgetSession() {
  generation++;
  csrf = undefined;
}

type Options = {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
  reportExpiry?: boolean;
  renewCsrfOnRejection?: boolean;
  emptyResponse?: boolean;
  onHeaders?: (headers: Headers) => void;
  csrfProtectedRead?: boolean;
  idempotencyKey?: string;
};

async function request(path: string, options: Options = {}) {
  const { method = "GET", body, signal, reportExpiry = true } = options;
  const current = generation;
  const headers = new Headers({ Accept: "application/json" });
  if ((method !== "GET" || options.csrfProtectedRead) && csrf)
    headers.set("X-CSRF-Token", csrf);
  if (body !== undefined) headers.set("Content-Type", "application/json");
  if (options.idempotencyKey)
    headers.set("Idempotency-Key", options.idempotencyKey);
  const response = await fetch(`/api/v1${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "same-origin",
    cache: "no-store",
    referrerPolicy: options.csrfProtectedRead ? "same-origin" : undefined,
    redirect: "error",
    signal,
  });
  const data: unknown = await response.json().catch(() => undefined);
  signal?.throwIfAborted();
  if (current !== generation)
    throw new DOMException("Session changed", "AbortError");
  const next = response.headers.get("X-CSRF-Token");
  if (next) {
    if (method !== "GET") generation++;
    csrf = next;
  }
  if (!response.ok) {
    const error = failure.safeParse(data);
    if (error.success) {
      if (reportExpiry && error.data.error.code === "AUTHENTICATION_REQUIRED")
        handleExpiry?.();
      const code = error.data.error.code;
      const delay = Number(response.headers.get("Retry-After"));
      const message =
        code === "GITHUB_RATE_LIMITED" &&
        Number.isSafeInteger(delay) &&
        delay > 0
          ? `GitHub is limiting requests. Try again at ${new Date(Date.now() + delay * 1000).toLocaleTimeString()}.`
          : error.data.error.message;
      throw new ApiError(
        code,
        message,
        Number.isSafeInteger(delay) && delay > 0
          ? Date.now() + delay * 1000
          : undefined,
      );
    }
    throw new ApiError(
      "HTTP_ERROR",
      "CodeSync could not complete this request. Try again.",
    );
  }
  if (options.emptyResponse && response.status !== 204)
    throw new ApiError(
      "RESPONSE_INVALID",
      "CodeSync returned an unexpected response. Try again.",
    );
  options.onHeaders?.(response.headers);
  return data;
}

let currentStatus:
  { generation: number; promise: Promise<unknown> } | undefined;
function sessionStatus() {
  if (currentStatus?.generation === generation) return currentStatus.promise;
  const promise = request("/auth/me", {
    reportExpiry: false,
    signal: AbortSignal.timeout(5000),
  }).finally(() => {
    if (currentStatus?.promise === promise) currentStatus = undefined;
  });
  currentStatus = { generation, promise };
  return promise;
}

async function ensureCsrf() {
  if (csrf) return;
  try {
    await sessionStatus();
  } catch (error) {
    if (!(
      error instanceof ApiError &&
      error.code === "AUTHENTICATION_REQUIRED" &&
      csrf
    ))
      throw error;
  }
}

export async function socketCsrf(signal: AbortSignal) {
  await sessionStatus();
  signal.throwIfAborted();
  if (!csrf)
    throw new ApiError("AUTHENTICATION_REQUIRED", "Sign in to continue.");
  return csrf;
}

async function requestMutation(path: string, options: Options) {
  await ensureCsrf();
  options.signal?.throwIfAborted();
  const started = generation;
  const sentCsrf = csrf;
  try {
    return await request(path, options);
  } catch (error) {
    if (
      !options.renewCsrfOnRejection ||
      !(error instanceof ApiError) ||
      error.code !== "CSRF_REJECTED" ||
      started !== generation
    )
      throw error;

    // CSRF middleware rejects the request before any public auth handler runs.
    options.signal?.throwIfAborted();
    if (csrf === sentCsrf) csrf = undefined;
    await ensureCsrf();
    options.signal?.throwIfAborted();
    if (started !== generation)
      throw new DOMException("Session changed", "AbortError");
    return request(path, options);
  }
}

export async function api<T>(
  path: string,
  schema: z.ZodType<T>,
  options: Options = {},
): Promise<T> {
  const raw = await (options.csrfProtectedRead ||
  (options.method && options.method !== "GET")
    ? requestMutation(path, options)
    : path === "/auth/me"
      ? sessionStatus()
      : request(path, options));
  options.signal?.throwIfAborted();
  const result = z
    .object({ success: z.literal(true), data: schema })
    .safeParse(raw);
  if (!result.success)
    throw new ApiError(
      "RESPONSE_INVALID",
      "CodeSync returned an unexpected response. Try again.",
    );
  return result.data.data;
}

export async function apiEmpty(path: string, options: Options) {
  await requestMutation(path, { ...options, emptyResponse: true });
  options.signal?.throwIfAborted();
}

export function errorMessage(error: unknown) {
  return error instanceof ApiError
    ? error.message
    : "CodeSync is temporarily unavailable. Try again.";
}

export const isAbort = (error: unknown) =>
  error instanceof DOMException && error.name === "AbortError";
