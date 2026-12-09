import { randomUUID } from "node:crypto";
import type { Request, RequestHandler, Response } from "express";
import type { z } from "zod";
import { invalid } from "./errors.ts";

export type Audit = (
  event: string,
  fields?: Record<string, string | number>,
) => void;
export const audit: Audit = (event, fields) =>
  console.log(JSON.stringify({ event, ...fields }));

export function requestMetadata(log: Audit): RequestHandler {
  return (request, response, next) => {
    const id = randomUUID();
    const start = performance.now();
    response.setHeader("X-Request-Id", id);
    response.on("finish", () =>
      log("request", {
        id,
        method: request.method,
        route: response.locals.route ?? "unmatched",
        status: response.statusCode,
        outcome: response.locals.outcome ?? "completed",
        duration_ms: Math.round(performance.now() - start),
      }),
    );
    next();
  };
}

export function noBody(request: Request) {
  if (
    request.headers["transfer-encoding"] !== undefined ||
    (request.headers["content-length"] !== undefined &&
      request.headers["content-length"] !== "0")
  )
    throw invalid("This route does not accept a body.");
}

export function jsonOnly(
  request: Request,
  _response: Response,
  next: () => void,
) {
  if (!request.is("application/json"))
    throw invalid("Send an application/json body.");
  next();
}

export function parse<T>(
  schema: z.ZodType<T>,
  input: unknown,
  feedback?: Record<string, string>,
): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    const field = result.error.issues[0]?.path[0];
    const message =
      typeof field === "string" && feedback && Object.hasOwn(feedback, field)
        ? feedback[field]
        : undefined;
    throw invalid(message);
  }
  return result.data;
}

export function success(response: Response, data: unknown) {
  response.json({ success: true, data });
}
