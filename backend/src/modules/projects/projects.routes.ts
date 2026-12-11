import { Router } from "express";
import type { RequestHandler } from "express";
import { HttpError } from "../../middleware/errors.ts";
import type { RateLimits } from "../../middleware/rate.ts";
import { bodyless, noRequestBody, route } from "../../middleware/route.ts";
import type { SessionHttp } from "../auth/session.http.ts";
import { projectJson } from "./projects.body.ts";
import type { projectsController } from "./projects.controller.ts";

export function projectsRoutes(
  controller: ReturnType<typeof projectsController>,
  session: SessionHttp,
  limits: RateLimits,
) {
  const router = Router({ strict: true, caseSensitive: true });
  const verified: RequestHandler = (request, _response, next) => {
    if (!session.existing(request)?.principal?.verified)
      throw new HttpError(
        403,
        "EMAIL_VERIFICATION_REQUIRED",
        "Verify your email to continue.",
      );
    next();
  };
  const access = [session.load, session.requireSession, verified];
  function get(path: string, handler: RequestHandler, query = false) {
    router.get(
      path,
      route(path),
      limits.network("READS"),
      ...access,
      ...(query ? [noRequestBody] : bodyless),
      handler,
    );
  }
  function write(
    method: "post" | "patch" | "delete",
    path: string,
    handler: RequestHandler,
    body = false,
  ) {
    router[method](
      path,
      route(path),
      limits.network("WRITES"),
      ...access,
      session.checkCsrf,
      ...(body ? projectJson : bodyless),
      handler,
    );
  }
  get("/projects", controller.list, true);
  write("post", "/projects", controller.create, true);
  get("/projects/:id", controller.detail);
  write("patch", "/projects/:id", controller.update, true);
  write("post", "/projects/:id/archive", controller.archive);
  get("/projects/:id/members", controller.members, true);
  write("post", "/projects/:id/members", controller.assign, true);
  write("patch", "/projects/:id/members/:userId", controller.changeRole, true);
  write("delete", "/projects/:id/members/:userId", controller.remove);
  get("/projects/:id/milestones", controller.milestones, true);
  write("post", "/projects/:id/milestones", controller.createMilestone, true);
  get("/milestones/:id", controller.milestone);
  write("patch", "/milestones/:id", controller.updateMilestone, true);
  return router;
}
