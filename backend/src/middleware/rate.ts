import { createHmac } from "node:crypto";
import type { Request, RequestHandler, Response } from "express";
import type { Config } from "../config/env.ts";
import { HttpError, rateLimited } from "./errors.ts";

type Counter = { count: number; until: number };
export class ChatLimit extends HttpError {
  readonly seconds: number;
  constructor(seconds: number) {
    super(429, "RATE_LIMITED", "Too many requests. Try again shortly.");
    this.seconds = seconds;
  }
}

export class RateLimits {
  private readonly policies = new Map<string, Map<string, Counter>>();
  private readonly invitationCounters = new Map<string, number[]>();

  private readonly config: Config;

  constructor(config: Config) {
    this.config = config;
  }

  private take(
    policy: string,
    value: string,
    limit: number,
    response?: Pick<Response, "setHeader">,
    seconds = this.config.RATE_WINDOW_SECONDS,
  ) {
    const now = performance.now();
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
      if (!response) throw new ChatLimit(Math.max(1, remaining));
      response.setHeader("Retry-After", Math.max(1, remaining));
      throw rateLimited();
    }
    entry.count++;
  }

  chat(
    kind: "connect" | "command" | "message" | "manage" | "read",
    key: string,
    response?: Response,
  ) {
    const limits = {
      connect: 30,
      command: 120,
      message: 60,
      manage: 10,
      read: 120,
    };
    this.take("chat:" + kind, key, limits[kind], response, 60);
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

  workspace(kind: "READS" | "WRITES", id: string, response: Response) {
    this.take(
      `workspace:${kind}`,
      id,
      this.config[`RATE_NETWORK_${kind}`],
      response,
    );
  }

  workspacePrincipal(
    kind: "READS" | "WRITES" | "TOKEN",
    id: string,
    response: Response,
  ) {
    this.take(
      `workspace-principal:${kind}`,
      id,
      this.config[`RATE_SCOPED_${kind}`],
      response,
    );
  }

  invitation(
    workspace: string,
    manager: string,
    email: string,
    response: Response,
  ) {
    const now = performance.now();
    const window = 15 * 60 * 1000;
    const cooldown = this.config.WORKSPACE_INVITATION_COOLDOWN_SECONDS * 1000;
    const counters = this.invitationCounters;
    for (const [key, attempts] of counters) {
      if ((attempts.at(-1) ?? 0) > now - window) break;
      counters.delete(key);
    }
    const policies = [
      { scope: ["recipient", workspace, email], max: 5, cooldown },
      { scope: ["manager", manager], max: 10, cooldown: 0 },
      { scope: ["workspace", workspace], max: 30, cooldown: 0 },
    ];
    const keys = policies.map((policy) => {
      const key = createHmac("sha256", this.config.SESSION_SECRET)
        .update(JSON.stringify(policy.scope))
        .digest("base64url");
      const attempts = (counters.get(key) ?? []).filter(
        (attempt) => attempt > now - window,
      );
      const first = attempts[0];
      const last = attempts.at(-1);
      return {
        key,
        attempts,
        retry: Math.max(
          first !== undefined && attempts.length >= policy.max
            ? first + window - now
            : 0,
          last !== undefined ? last + policy.cooldown - now : 0,
        ),
      };
    });
    const extra = keys.filter(({ key }) => !counters.has(key)).length;
    const retry = Math.max(
      ...keys.map(({ retry }) => retry),
      counters.size + extra > this.config.RATE_MAX_KEYS ? window : 0,
    );
    if (retry > 0) {
      response.setHeader("Retry-After", Math.ceil(retry / 1000));
      throw rateLimited();
    }
    for (const { key, attempts } of keys) {
      counters.delete(key);
      counters.set(key, [...attempts, now]);
    }
  }
}
