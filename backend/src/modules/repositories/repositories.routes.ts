import { Router } from "express";
import type { Request, RequestHandler, Response } from "express";
import { z } from "zod";
import {
  GitHubFailure,
  upstreamError,
} from "../../integrations/github/github.client.ts";
import type { Config } from "../../config/env.ts";
import {
  csrfRejected,
  HttpError,
  unauthenticated,
} from "../../middleware/errors.ts";
import type { RateLimits } from "../../middleware/rate.ts";
import { parse, success } from "../../middleware/request.ts";
import { noRequestBody, route } from "../../middleware/route.ts";
import { strictJson } from "../../middleware/strict-json.ts";
import { equalsSecret, isOpaque } from "../auth/auth.crypto.ts";
import type { SessionHttp } from "../auth/session.http.ts";
import type { GitHubConnection } from "./github-connection.service.ts";
import type { Repositories } from "./repositories.service.ts";
import {
  callbackQuery,
  connectQuery,
  fileQuery,
  installId,
  linkBody,
  pageQuery,
  projectQuery,
  prQuery,
} from "./repositories.schema.ts";

export function providerError(error: unknown, response: Response): never {
  if (!(error instanceof GitHubFailure)) throw error;
  if (error.retryAt) {
    response.setHeader(
      "Retry-After",
      Math.max(1, Math.ceil((error.retryAt - Date.now()) / 1000)),
    );
    throw new HttpError(
      429,
      "GITHUB_RATE_LIMITED",
      "GitHub is limiting requests. Try again after the indicated delay.",
    );
  }
  if ([403, 404, 422].includes(error.status))
    throw new HttpError(
      409,
      "REPOSITORY_ACCESS_REVOKED",
      "GitHub repository access is unavailable.",
    );
  throw upstreamError();
}

export function repositoryRoutes(
  repositories: Repositories,
  connection: GitHubConnection,
  session: SessionHttp,
  limits: RateLimits,
  origin: Config["PUBLIC_ORIGIN"],
) {
  const router = Router({ strict: true, caseSensitive: true });
  const callback = Router({ strict: true, caseSensitive: true });
  const access = [session.load, session.requireVerified];
  function actor(
    request: Request,
    response: Response,
    kind: "READS" | "WRITES" | "CREDENTIALS",
  ) {
    const context = session.session(request);
    if (!context.principal?.verified) throw unauthenticated();
    const principal = context.principal;
    return {
      sessionId: context.id,
      principal,
      budget: (workspace: string) =>
        limits.scoped(
          kind,
          "repository:" + workspace + ":" + principal.userId,
          request,
          response,
        ),
    };
  }
  function read(path: string, handler: RequestHandler) {
    router.get(
      path,
      route(path),
      limits.network("READS"),
      ...access,
      noRequestBody,
      async (request, response, next) => {
        try {
          await handler(request, response, next);
        } catch (error) {
          providerError(error, response);
        }
      },
    );
  }
  const connectCsrf: RequestHandler = (request, _response, next) => {
    const supplied = request.get("X-CSRF-Token");
    const sentOrigin = request.get("Origin");
    let allowed = sentOrigin === origin;
    if (!sentOrigin) {
      try {
        allowed = new URL(request.get("Referer") ?? "").origin === origin;
      } catch {
        allowed = false;
      }
    }
    if (
      !allowed ||
      request.get("Sec-Fetch-Site") !== "same-origin" ||
      !["cors", "same-origin"].includes(request.get("Sec-Fetch-Mode") ?? "") ||
      request.get("Sec-Fetch-Dest") !== "empty" ||
      [request.get("Sec-Purpose"), request.get("Purpose")].some((value) =>
        /\bprefetch\b/i.test(value ?? ""),
      ) ||
      !isOpaque(supplied) ||
      !equalsSecret(supplied, session.session(request).csrf)
    )
      throw csrfRejected();
    next();
  };
  router.get(
    "/github/connect",
    route("/github/connect"),
    limits.network("CREDENTIALS"),
    ...access,
    noRequestBody,
    connectCsrf,
    async (request, response) => {
      const query = parse(connectQuery, request.query);
      const url = await connection.start(
        actor(request, response, "CREDENTIALS"),
        query.workspace_id,
        query.project_id ?? null,
        query.mode,
      );
      success(response, { authorization_url: url });
    },
  );
  callback.get(
    "/github/callback",
    route("/github/callback"),
    limits.network("CREDENTIALS"),
    ...access,
    noRequestBody,
    async (request, response) => {
      if (
        !request.query.state &&
        Object.keys(request.query).every((key) =>
          ["installation_id", "setup_action"].includes(key),
        )
      ) {
        response.redirect(303, "/repositories?connection=restart");
        return;
      }
      const query = parse(callbackQuery, request.query);
      try {
        const input =
          "installation_id" in query
            ? {
                state: query.state,
                candidate: query.installation_id,
                action: query.setup_action,
              }
            : query;
        response.redirect(
          303,
          await connection.callback(
            actor(request, response, "CREDENTIALS"),
            input,
          ),
        );
      } catch (error) {
        if (
          error instanceof GitHubFailure ||
          (error instanceof HttpError &&
            [404, 409, 502, 503].includes(error.status))
        ) {
          response.redirect(303, "/repositories?connection=failed");
          return;
        }
        throw error;
      }
    },
  );
  read("/repositories", async (request, response) => {
    const query = parse(projectQuery, request.query);
    success(
      response,
      await repositories.list(actor(request, response, "READS"), query, query),
    );
  });
  read("/github/installations", async (request, response) => {
    const query = parse(projectQuery, request.query);
    success(
      response,
      await repositories.installs(
        actor(request, response, "READS"),
        query,
        query,
      ),
    );
  });
  read("/github/installations/:id/repositories", async (request, response) => {
    const query = parse(projectQuery, request.query);
    success(
      response,
      await repositories.candidates(
        actor(request, response, "READS"),
        query,
        parse(installId, request.params).id,
        query,
      ),
    );
  });
  router.post(
    "/repositories",
    route("/repositories"),
    limits.network("WRITES"),
    ...access,
    session.checkCsrf,
    ...strictJson,
    async (request, response) => {
      const body = parse(linkBody, request.body);
      try {
        const linked = await repositories.link(
          actor(request, response, "WRITES"),
          body,
          body.installation_id,
          body.github_repo_id,
        );
        response.status(201).location("/api/v1/repositories/" + linked.id);
        success(response, linked);
      } catch (error) {
        providerError(error, response);
      }
    },
  );
  read("/repositories/:id", async (request, response) => {
    parse(z.strictObject({}), request.query);
    success(
      response,
      await repositories.details(
        actor(request, response, "READS"),
        parse(installId, request.params).id,
      ),
    );
  });
  read("/repositories/:id/branches", async (request, response) => {
    success(
      response,
      await repositories.branchList(
        actor(request, response, "READS"),
        parse(installId, request.params).id,
        parse(pageQuery, request.query),
      ),
    );
  });
  read("/repositories/:id/files", async (request, response) => {
    success(
      response,
      await repositories.files(
        actor(request, response, "READS"),
        parse(installId, request.params).id,
        parse(fileQuery, request.query),
      ),
    );
  });
  read("/repositories/:id/commits", async (request, response) => {
    success(
      response,
      await repositories.facts(
        actor(request, response, "READS"),
        parse(installId, request.params).id,
        "commits",
        parse(pageQuery, request.query),
      ),
    );
  });
  read("/repositories/:id/pulls", async (request, response) => {
    const query = parse(prQuery, request.query);
    success(
      response,
      await repositories.facts(
        actor(request, response, "READS"),
        parse(installId, request.params).id,
        "pulls",
        query,
        query.state,
      ),
    );
  });
  return { router, callback };
}
