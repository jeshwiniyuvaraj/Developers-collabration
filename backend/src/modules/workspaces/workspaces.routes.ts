import { Router } from "express";
import type { RequestHandler } from "express";
import { HttpError } from "../../middleware/errors.ts";
import type { RateLimits } from "../../middleware/rate.ts";
import {
  bodyless,
  json,
  noRequestBody,
  route,
} from "../../middleware/route.ts";
import type { SessionHttp } from "../auth/session.http.ts";
import type { workspaceController } from "./workspaces.controller.ts";

export function workspaceRoutes(
  controller: ReturnType<typeof workspaceController>,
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
  function get(path: string, handler: RequestHandler, query = false) {
    router.get(
      path,
      route(path),
      limits.network("READS"),
      session.load,
      session.requireSession,
      verified,
      ...(query ? [noRequestBody] : bodyless),
      handler,
    );
  }
  function mutate(
    method: "post" | "patch" | "delete",
    path: string,
    handler: RequestHandler,
    body = false,
    limit: "WRITES" | "MAIL" | "TOKEN" = "WRITES",
  ) {
    router[method](
      path,
      route(path),
      limits.network(limit),
      session.load,
      session.requireSession,
      verified,
      session.checkCsrf,
      ...(body ? json : bodyless),
      handler,
    );
  }

  get("/workspaces", controller.list, true);
  mutate("post", "/workspaces", controller.create, true);
  get("/workspaces/:id", controller.details, true);
  mutate("patch", "/workspaces/:id", controller.update, true);
  mutate("post", "/workspaces/:id/leave", controller.leave);
  get("/workspaces/:id/members", controller.members, true);
  mutate(
    "patch",
    "/workspaces/:id/members/:userId",
    controller.changeMember,
    true,
  );
  mutate("delete", "/workspaces/:id/members/:userId", controller.removeMember);
  get("/workspaces/:id/invitations", controller.listInvites, true);
  mutate("post", "/workspaces/:id/invitations", controller.issue, true, "MAIL");
  mutate(
    "post",
    "/invitations/:id/resend",
    controller.manageInvite("resend"),
    false,
    "MAIL",
  );
  mutate("post", "/invitations/:id/revoke", controller.manageInvite("revoke"));
  mutate(
    "post",
    "/invitations/:id/accept",
    controller.redeemInvite("accept"),
    true,
    "TOKEN",
  );
  mutate(
    "post",
    "/invitations/:id/decline",
    controller.redeemInvite("decline"),
    true,
    "TOKEN",
  );
  get("/workspaces/:id/teams", controller.teams, true);
  mutate("post", "/workspaces/:id/teams", controller.createTeam, true);
  get("/workspaces/:id/teams/:teamId", controller.team);
  mutate("patch", "/workspaces/:id/teams/:teamId", controller.updateTeam, true);
  mutate("delete", "/workspaces/:id/teams/:teamId", controller.deleteTeam);
  get("/workspaces/:id/teams/:teamId/members", controller.teamMembers, true);
  mutate(
    "post",
    "/workspaces/:id/teams/:teamId/members",
    controller.addTeamMember,
    true,
  );
  mutate(
    "delete",
    "/workspaces/:id/teams/:teamId/members/:userId",
    controller.removeTeamMember,
  );
  return router;
}
