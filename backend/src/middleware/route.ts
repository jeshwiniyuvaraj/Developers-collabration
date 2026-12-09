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
export const json = [
  queryless,
  jsonOnly,
  express.json({ limit: "12kb", inflate: false, strict: true }),
];
