import { Router } from "express";
import type { RateLimits } from "../../middleware/rate.ts";
import { bodyless, json, route } from "../../middleware/route.ts";
import type { AuthController } from "./auth.controller.ts";
import type { SessionHttp } from "./session.http.ts";

export function authRoutes(
  controller: AuthController,
  session: SessionHttp,
  limits: RateLimits,
) {
  const router = Router({ strict: true, caseSensitive: true });
  const network = (kind: Parameters<RateLimits["network"]>[0]) =>
    limits.network(kind);

  router.get(
    "/me",
    route("/auth/me"),
    network("READS"),
    bodyless,
    session.load,
    controller.me,
  );
  router.post(
    "/register",
    route("/auth/register"),
    network("CREDENTIALS"),
    network("MAIL"),
    session.load,
    session.checkCsrf,
    ...json,
    controller.register,
  );
  router.post(
    "/verify",
    route("/auth/verify"),
    network("TOKEN"),
    session.load,
    session.checkCsrf,
    ...json,
    controller.verify,
  );
  router.post(
    "/resend-verification",
    route("/auth/resend-verification"),
    network("MAIL"),
    session.load,
    session.checkCsrf,
    ...json,
    controller.email("verification"),
  );
  router.post(
    "/login",
    route("/auth/login"),
    network("CREDENTIALS"),
    session.load,
    session.checkCsrf,
    ...json,
    controller.login,
  );
  router.post(
    "/logout",
    route("/auth/logout"),
    network("LOGOUT"),
    session.load,
    session.requireSession,
    session.checkCsrf,
    bodyless,
    controller.logout,
  );
  router.post(
    "/forgot",
    route("/auth/forgot"),
    network("MAIL"),
    session.load,
    session.checkCsrf,
    ...json,
    controller.email("reset"),
  );
  router.post(
    "/reset",
    route("/auth/reset"),
    network("TOKEN"),
    network("CREDENTIALS"),
    session.load,
    session.checkCsrf,
    ...json,
    controller.reset,
  );
  router.post(
    "/change-password",
    route("/auth/change-password"),
    network("WRITES"),
    network("CREDENTIALS"),
    session.load,
    session.requireVerified,
    session.checkCsrf,
    ...json,
    controller.change,
  );
  return router;
}
