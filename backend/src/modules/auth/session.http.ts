import type { Request, RequestHandler, Response } from "express";
import type { Config } from "../../config/env.ts";
import { csrfRejected, unauthenticated } from "../../middleware/errors.ts";
import { equalsSecret, isOpaque } from "./auth.crypto.ts";
import type { Session, Sessions } from "./session.service.ts";

export const csrfHeader = "X-CSRF-Token";

export class SessionHttp {
  private readonly cookie: string;
  private readonly options: {
    httpOnly: true;
    secure: boolean;
    sameSite: "lax";
    path: "/";
  };
  private readonly context = new WeakMap<Request, Session>();

  private readonly sessions: Sessions;
  private readonly origin: Config["PUBLIC_ORIGIN"];

  constructor(
    sessions: Sessions,
    origin: Config["PUBLIC_ORIGIN"],
    secure: boolean,
  ) {
    this.sessions = sessions;
    this.origin = origin;

    this.cookie = secure ? "__Host-codesync_session" : "codesync_session";
    this.options = { httpOnly: true, secure, sameSite: "lax", path: "/" };
  }

  readonly originPolicy: RequestHandler = (request, _response, next) => {
    const origin = request.get("Origin");
    const fetchSite = request.get("Sec-Fetch-Site");
    if (
      (origin && origin !== this.origin) ||
      (fetchSite && !["same-origin", "none"].includes(fetchSite))
    )
      throw csrfRejected();
    next();
  };

  async fromCookie(header: string | undefined) {
    const cookies = header?.split(";") ?? [];
    const matching = cookies
      .map((part) => part.trim())
      .filter((part) => part.startsWith(`${this.cookie}=`));
    const id =
      matching.length === 1
        ? matching[0]?.slice(this.cookie.length + 1)
        : undefined;
    return isOpaque(id) ? this.sessions.find(id) : undefined;
  }

  readonly load: RequestHandler = async (request, _response, next) => {
    const session = await this.fromCookie(request.get("Cookie"));
    if (session) this.context.set(request, session);
    next();
  };

  readonly requireSession: RequestHandler = (request, _response, next) => {
    if (!this.context.get(request)?.principal) throw unauthenticated();
    next();
  };

  readonly requireVerified: RequestHandler = (request, _response, next) => {
    if (!this.context.get(request)?.principal?.verified)
      throw unauthenticated();
    next();
  };

  readonly checkCsrf: RequestHandler = (request, _response, next) => {
    const session = this.context.get(request);
    const supplied = request.get(csrfHeader);
    if (
      request.get("Origin") !== this.origin ||
      !session ||
      !isOpaque(supplied) ||
      !equalsSecret(supplied, session.csrf)
    )
      throw csrfRejected();
    next();
  };

  session(request: Request) {
    const context = this.context.get(request);
    if (!context) throw unauthenticated();
    return context;
  }

  existing(request: Request) {
    return this.context.get(request);
  }

  async bootstrap(request: Request, response: Response) {
    const session = this.context.get(request);
    if (session) {
      response.setHeader(csrfHeader, session.csrf);
      if (session.principal?.verified) return session;
    } else {
      this.rotate(response, await this.sessions.anonymous());
    }
    throw unauthenticated();
  }

  rotate(response: Response, session: Session) {
    // The DB is the idle deadline authority. Authenticated cookies may live to the absolute deadline.
    const expires = session.principal
      ? new Date(session.principal.state.absolute_expires_at)
      : session.expires;
    response.cookie(this.cookie, session.id, { ...this.options, expires });
    response.setHeader(csrfHeader, session.csrf);
  }

  clear(response: Response) {
    response.clearCookie(this.cookie, this.options);
  }
}
