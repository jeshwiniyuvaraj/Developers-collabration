import express from "express";
import type { RequestHandler } from "express";
import { emptyQuery } from "../modules/auth/auth.schema.ts";
import { jsonOnly, noBody, parse } from "./request.ts";

export function route(name: string): RequestHandler {
  return (_request, response, next) => {
    response.locals.route = name;
    next();
  };
}

const queryless: RequestHandler = (request, _response, next) => {
  parse(emptyQuery, request.query);
  next();
};

export const noRequestBody: RequestHandler = (request, _response, next) => {
  noBody(request);
  next();
};

export const bodyless = [queryless, noRequestBody];
type JsonVerify = NonNullable<Parameters<typeof express.json>[0]>["verify"];
export function jsonBody(verify?: JsonVerify, limit = "12kb") {
  return [
    queryless,
    jsonOnly,
    express.json({
      limit,
      inflate: false,
      strict: true,
      verify,
    }),
  ];
}

export const json = jsonBody();
