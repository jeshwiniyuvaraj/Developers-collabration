import { Router } from "express";
import type { RequestHandler } from "express";
import { HttpError } from "../../middleware/errors.ts";
import type { RateLimits } from "../../middleware/rate.ts";
import { bodyless, noRequestBody, route } from "../../middleware/route.ts";
import { strictJson } from "../../middleware/strict-json.ts";
import type { SessionHttp } from "../auth/session.http.ts";
import type { tasksController } from "./tasks.controller.ts";

export function tasksRoutes(
  controller: ReturnType<typeof tasksController>,
  session: SessionHttp,
  limits: RateLimits,
) {
  const router = Router({ strict: true, caseSensitive: true });
  const verified: RequestHandler = (request, _response, next) => {
    if (!session.existing(request)?.principal?.verified)
      throw new HttpError(
        401,
        "AUTHENTICATION_REQUIRED",
        "Sign in to continue.",
      );
    next();
  };
  const access = [session.load, session.requireSession, verified];
  function get(path: string, handler: RequestHandler, withQuery = false) {
    router.get(
      path,
      route(path),
      limits.network("READS"),
      ...access,
      ...(withQuery ? [noRequestBody] : bodyless),
      handler,
    );
  }
  function write(
    method: "post" | "patch" | "delete",
    path: string,
    handler: RequestHandler,
  ) {
    router[method](
      path,
      route(path),
      limits.network("WRITES"),
      ...access,
      session.checkCsrf,
      ...(method === "delete" ? [noRequestBody] : strictJson),
      handler,
    );
  }
  get("/tasks", controller.listTasks, true);
  write("post", "/tasks", controller.createTask);
  get("/tasks/:id", controller.task);
  write("patch", "/tasks/:id", controller.patchTask);
  write("delete", "/tasks/:id", controller.deleteTask);
  get("/tasks/:id/events", controller.events, true);
  get("/sprints", controller.listSprints, true);
  write("post", "/sprints", controller.createSprint);
  get("/sprints/:id", controller.sprint);
  write("patch", "/sprints/:id", controller.patchSprint);
  write("post", "/sprints/:id/close", controller.closeSprint);
  return router;
}
