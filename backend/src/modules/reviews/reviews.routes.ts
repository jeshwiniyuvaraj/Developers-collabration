import { Router } from "express";
import type { Request, RequestHandler, Response } from "express";
import { z } from "zod";
import { invalid, unauthenticated } from "../../middleware/errors.ts";
import type { RateLimits } from "../../middleware/rate.ts";
import { parse, success } from "../../middleware/request.ts";
import { bodyless, noRequestBody, route } from "../../middleware/route.ts";
import { strictJsonBody } from "../../middleware/strict-json.ts";
import { linkStatePrefix } from "../auth/github-identity.ts";
import type { GitHubIdentity } from "../auth/github-identity.ts";
import type { SessionHttp } from "../auth/session.http.ts";
import { providerError } from "../repositories/repositories.routes.ts";
import { uuid } from "../workspaces/workspaces.schema.ts";
import type { ReviewSubmissions } from "./review-submissions.service.ts";
import {
  assignmentBody,
  commentBody,
  page,
  queueQuery,
  reviewBody,
} from "./reviews.schema.ts";
import type { Reviews } from "./reviews.service.ts";

const linkCallback = z
  .strictObject({
    state: z.string().regex(/^review_[A-Za-z0-9_-]{43}$/),
    code: z.string().min(1).max(256).optional(),
    error: z.string().max(100).optional(),
    error_description: z.string().max(500).optional(),
    error_uri: z.string().max(2048).optional(),
  })
  .refine((value) => Boolean(value.code) !== Boolean(value.error));

export function reviewRoutes(
  reviews: Reviews,
  submissions: ReviewSubmissions,
  identity: GitHubIdentity,
  session: SessionHttp,
  limits: RateLimits,
) {
  const router = Router({ strict: true, caseSensitive: true });
  const callbacks = Router({ strict: true, caseSensitive: true });
  const access = [session.load, session.requireVerified];
  function actor(
    request: Request,
    response: Response,
    kind: "READS" | "WRITES" | "CREDENTIALS",
  ) {
    const context = session.session(request);
    if (!context.principal?.verified) throw unauthenticated();
    const principal = context.principal;
    const charged = new Set<string>();
    return {
      sessionId: context.id,
      principal,
      budget: (workspace: string) => {
        if (charged.has(workspace)) return;
        limits.scoped(
          kind,
          "reviews:" + workspace + ":" + principal.userId,
          request,
          response,
        );
        charged.add(workspace);
      },
    };
  }
  function run(
    handler: (request: Request, response: Response) => Promise<void>,
  ): RequestHandler {
    return async (request, response) => {
      try {
        await handler(request, response);
      } catch (error) {
        providerError(error, response);
      }
    };
  }
  const read = (
    path: string,
    handler: Parameters<typeof run>[0],
    empty = false,
  ) =>
    router.get(
      path,
      route(path),
      limits.network("READS"),
      ...access,
      ...(empty ? bodyless : [noRequestBody]),
      run(handler),
    );
  const write = (
    method: "post" | "delete",
    path: string,
    handler: Parameters<typeof run>[0],
    empty = false,
    kind: "WRITES" | "CREDENTIALS" = "WRITES",
  ) =>
    router[method](
      path,
      route(path),
      limits.network(kind),
      ...access,
      session.checkCsrf,
      ...(empty ? bodyless : strictJsonBody("104kb")),
      run(handler),
    );
  const id = (request: Request) => parse(uuid, request.params.id);

  read("/reviews", async (request, response) => {
    success(
      response,
      await reviews.queue(
        actor(request, response, "READS"),
        parse(queueQuery, request.query),
      ),
    );
  });
  read("/pulls/:id/reviews", async (request, response) => {
    success(
      response,
      await reviews.history(
        actor(request, response, "READS"),
        id(request),
        parse(page, request.query),
      ),
    );
  });
  read("/pulls/:id/files", async (request, response) => {
    success(
      response,
      await reviews.files(
        actor(request, response, "READS"),
        id(request),
        parse(page, request.query),
      ),
    );
  });
  read(
    "/review-submissions/:id",
    async (request, response) => {
      success(
        response,
        await reviews.receipt(actor(request, response, "READS"), id(request)),
      );
    },
    true,
  );
  write("post", "/pulls/:id/reviewers", async (request, response) => {
    const { reviewer_id } = parse(assignmentBody, request.body);
    const result = await reviews.assignment(
      actor(request, response, "WRITES"),
      id(request),
      reviewer_id,
      false,
    );
    success(response.status(result.created ? 201 : 200), result.item);
  });
  write(
    "delete",
    "/pulls/:id/reviewers/:reviewerId",
    async (request, response) => {
      await reviews.assignment(
        actor(request, response, "WRITES"),
        id(request),
        parse(uuid, request.params.reviewerId),
        true,
      );
      response.status(204).end();
    },
    true,
  );

  for (const operation of ["review", "comment"] as const) {
    write(
      "post",
      "/pulls/:id/" + (operation === "review" ? "reviews" : "comments"),
      async (request, response) => {
        const headers = request.headersDistinct["idempotency-key"];
        if (headers?.length !== 1)
          throw invalid("Send one valid submission key.");
        const key = parse(uuid, headers[0]);
        const value =
          operation === "review"
            ? { operation, ...parse(reviewBody, request.body) }
            : { operation, ...parse(commentBody, request.body) };
        const result = await submissions.submit(
          actor(request, response, "WRITES"),
          id(request),
          key,
          value,
        );
        if (result.status === 201 || result.status === 202)
          response.location("/api/v1/review-submissions/" + result.item.id);
        success(response.status(result.status), result.item);
      },
    );
  }

  read(
    "/github/user-link",
    async (request, response) => {
      const current = actor(request, response, "READS");
      current.budget(current.principal.userId);
      success(response, await identity.status(current.principal.userId));
    },
    true,
  );
  write(
    "post",
    "/github/user-link",
    async (request, response) => {
      const current = actor(request, response, "CREDENTIALS");
      current.budget(current.principal.userId);
      success(response, { url: await identity.start(current) });
    },
    true,
    "CREDENTIALS",
  );
  write(
    "delete",
    "/github/user-link",
    async (request, response) => {
      const current = actor(request, response, "CREDENTIALS");
      current.budget(current.principal.userId);
      await identity.unlink(current);
      response.status(204).end();
    },
    true,
    "CREDENTIALS",
  );

  callbacks.get(
    "/github/callback",
    (request, _response, next) => {
      if (
        typeof request.query.state !== "string" ||
        !request.query.state.startsWith(linkStatePrefix)
      ) {
        next("route");
        return;
      }
      next();
    },
    route("/github/callback"),
    limits.network("CREDENTIALS"),
    ...access,
    noRequestBody,
    async (request, response) => {
      const value = parse(linkCallback, request.query);
      const current = actor(request, response, "CREDENTIALS");
      current.budget(current.principal.userId);
      try {
        await identity.finish(current, value.state, value.code);
        response.redirect(303, "/reviews?github=connected");
      } catch {
        response.redirect(303, "/reviews?github=failed");
      }
    },
  );
  return { router, callbacks };
}
