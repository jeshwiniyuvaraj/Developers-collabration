import { Router } from "express";
import type { RateLimits } from "../../middleware/rate.ts";
import {
  bodyless,
  json,
  noRequestBody,
  route,
} from "../../middleware/route.ts";
import type { SessionHttp } from "../auth/session.http.ts";
import type { ProfileController } from "./profile.controller.ts";

export function profileRoutes(
  controller: ProfileController,
  session: SessionHttp,
  limits: RateLimits,
) {
  const router = Router({ strict: true, caseSensitive: true });
  router.get(
    "/me",
    route("/profile/me"),
    limits.network("READS"),
    session.load,
    session.requireVerified,
    bodyless,
    controller.own,
  );
  router.patch(
    "/me",
    route("/profile/me"),
    limits.network("WRITES"),
    session.load,
    session.requireVerified,
    session.checkCsrf,
    ...json,
    controller.update,
  );
  router.get(
    "/me/activity",
    route("/profile/me/activity"),
    limits.network("READS"),
    session.load,
    session.requireVerified,
    noRequestBody,
    controller.activity,
  );
  router.get(
    "/:id",
    route("/profile/:id"),
    limits.network("READS"),
    session.load,
    session.requireVerified,
    noRequestBody,
    controller.peer,
  );
  return router;
}
