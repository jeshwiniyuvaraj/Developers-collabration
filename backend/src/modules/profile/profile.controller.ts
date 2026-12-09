import type { Request, Response } from "express";
import { unauthenticated } from "../../middleware/errors.ts";
import type { RateLimits } from "../../middleware/rate.ts";
import { parse, success } from "../../middleware/request.ts";
import type { SessionHttp } from "../auth/session.http.ts";
import type { Sessions } from "../auth/session.service.ts";
import {
  activityQuery,
  peerPath,
  peerQuery,
  profilePatch,
} from "./profile.schema.ts";
import type { ProfileService } from "./profile.service.ts";

const profileFeedback = {
  display_name: "Enter a display name with 2–50 characters.",
  bio: "Enter a bio with up to 500 characters using plain text.",
  avatar_url: "Enter an HTTPS image URL on an approved host.",
  github_url: "Enter an HTTPS link to a GitHub profile.",
  skills: "Enter up to 20 unique skills with 1–50 characters each.",
};

export class ProfileController {
  private readonly profile: ProfileService;
  private readonly sessionHttp: SessionHttp;
  private readonly sessions: Sessions;
  private readonly limits: RateLimits;
  private readonly avatarOrigins: readonly string[];

  constructor(
    profile: ProfileService,
    sessionHttp: SessionHttp,
    sessions: Sessions,
    limits: RateLimits,
    avatarOrigins: readonly string[],
  ) {
    this.profile = profile;
    this.sessionHttp = sessionHttp;
    this.sessions = sessions;
    this.limits = limits;
    this.avatarOrigins = avatarOrigins;
  }

  private context(
    request: Request,
    response: Response,
    kind: "READS" | "WRITES",
  ) {
    const session = this.sessionHttp.session(request);
    const principal = session.principal;
    if (!principal?.verified) throw unauthenticated();
    this.limits.scoped(kind, principal.userId, request, response);
    return { session, principal };
  }

  own = async (request: Request, response: Response) => {
    const { principal } = this.context(request, response, "READS");
    success(response, await this.profile.own(principal.userId));
  };

  update = async (request: Request, response: Response) => {
    const { principal, session } = this.context(request, response, "WRITES");
    const patch = parse(
      profilePatch(this.avatarOrigins),
      request.body,
      profileFeedback,
    );
    const result = await this.profile.update(principal.userId, patch);
    // Session renewal is auxiliary. A committed profile write still returns its updated DTO.
    await this.sessions.touch(session).catch(() => {
      response.locals.outcome = "SESSION_TOUCH_FAILED";
    });
    success(response, result);
  };

  peer = (request: Request, response: Response) => {
    this.context(request, response, "READS");
    parse(peerPath, request.params);
    parse(peerQuery, request.query);
    this.profile.peer();
  };

  activity = (request: Request, response: Response) => {
    this.context(request, response, "READS");
    parse(activityQuery, request.query);
    this.profile.activity();
  };
}
