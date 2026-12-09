import { createHmac } from "node:crypto";
import type { Request, RequestHandler, Response } from "express";
import type { Config } from "../config/env.ts";
import { rateLimited } from "./errors.ts";

type Counter = { count: number; until: number };

export class RateLimits {
  private readonly policies = new Map<string, Map<string, Counter>>();

  private readonly config: Config;

  constructor(config: Config) {
    this.config = config;
  }

  private take(
    policy: string,
    value: string,
    limit: number,
    response: Response,
  ) {
    const now = performance.now();
    const seconds = this.config.RATE_WINDOW_SECONDS;
    const key = createHmac("sha256", this.config.SESSION_SECRET)
      .update(value)
      .digest("base64url");
    const counters = this.policies.get(policy) ?? new Map<string, Counter>();
    this.policies.set(policy, counters);
    // Every counter has the same window. Remove only the expired insertion prefix.
    for (const [id, counter] of counters) {
      if (counter.until > now) break;
      counters.delete(id);
    }
    let entry = counters.get(key);
    if (!entry && counters.size < this.config.RATE_MAX_KEYS) {
      entry = { count: 0, until: now + seconds * 1000 };
      counters.set(key, entry);
    }
    if (!entry || entry.count >= limit) {
      const remaining = entry ? Math.ceil((entry.until - now) / 1000) : seconds;
      response.setHeader("Retry-After", Math.max(1, remaining));
      throw rateLimited();
    }
    entry.count++;
  }

  network(
    kind: "READS" | "WRITES" | "CREDENTIALS" | "MAIL" | "TOKEN" | "LOGOUT",
  ): RequestHandler {
    return (request, response, next) => {
      const key = kind === "LOGOUT" ? "WRITES" : kind;
      const max = this.config[`RATE_NETWORK_${key}`];
      this.take(`network:${kind}`, request.ip ?? "unknown", max, response);
      next();
    };
  }

  scoped(
    kind: "READS" | "WRITES" | "CREDENTIALS" | "TOKEN",
    key: string,
    request: Request,
    response: Response,
  ) {
    const scopedKey =
      kind === "CREDENTIALS" || kind === "TOKEN" ? `${request.ip}:${key}` : key;
    this.take(
      `scoped:${kind}`,
      scopedKey,
      this.config[`RATE_SCOPED_${kind}`],
      response,
    );
  }
}
