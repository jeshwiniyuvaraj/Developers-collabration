import type { IncomingMessage } from "node:http";
import type { RequestHandler } from "express";
import { invalid } from "./errors.ts";
import { jsonBody } from "./route.ts";

function hasDuplicateKeys(source: string) {
  const objects: (Set<string> | null)[] = [];
  for (const token of source.matchAll(/"(?:\\[\s\S]|[^"\\])*"|[{}[\]]/g)) {
    const value = token[0];
    if (value === "{") objects.push(new Set());
    else if (value === "[") objects.push(null);
    else if (value === "}" || value === "]") objects.pop();
    else if (
      source
        .slice(token.index + value.length)
        .trimStart()
        .startsWith(":")
    ) {
      const keys = objects.at(-1);
      if (!keys) continue;
      try {
        const key: unknown = JSON.parse(value);
        if (typeof key !== "string") continue;
        if (keys.has(key)) return true;
        keys.add(key);
      } catch {
        // Express reports malformed JSON through its shared error mapper.
      }
    }
  }
  return false;
}

const duplicates = new WeakSet<IncomingMessage>();
export const strictJsonBody = (limit?: string) => [
  ...jsonBody((request, _response, body, encoding) => {
    let source: string;
    try {
      source = new TextDecoder(encoding, { fatal: true }).decode(body);
    } catch {
      duplicates.add(request);
      return;
    }
    if (hasDuplicateKeys(source)) duplicates.add(request);
  }, limit),
  ((request, _response, next) => {
    if (duplicates.has(request)) throw invalid("Send each JSON field once.");
    next();
  }) satisfies RequestHandler,
];
export const strictJson = strictJsonBody();
