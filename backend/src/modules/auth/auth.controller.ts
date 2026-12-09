import type { Request, Response } from "express";
import { invalidToken } from "../../middleware/errors.ts";
import type { RateLimits } from "../../middleware/rate.ts";
import { parse, success } from "../../middleware/request.ts";
import {
  changeBody,
  emailBody,
  loginBody,
  readToken,
  registerBody,
  resetBody,
  tokenBody,
} from "./auth.schema.ts";
import type { AuthService } from "./auth.service.ts";
import type { Purpose } from "./auth.repository.ts";
import type { SessionHttp } from "./session.http.ts";

export class AuthController {
  private readonly auth: AuthService;
  private readonly sessionHttp: SessionHttp;
  private readonly limits: RateLimits;

  constructor(auth: AuthService, sessionHttp: SessionHttp, limits: RateLimits) {
    this.auth = auth;
    this.sessionHttp = sessionHttp;
    this.limits = limits;
  }

  me = async (request: Request, response: Response) => {
    const existing = this.sessionHttp.existing(request);
    if (existing)
      this.limits.scoped(
        "READS",
        existing.principal?.userId ?? existing.id,
        request,
        response,
      );
    const session = await this.sessionHttp.bootstrap(request, response);
    success(response, await this.auth.current(session));
  };

  register = async (request: Request, response: Response) => {
    const data = parse(registerBody, request.body);
    this.limits.scoped("CREDENTIALS", data.email, request, response);
    success(response, await this.auth.register(data));
  };

  email =
    (purpose: Purpose) => async (request: Request, response: Response) => {
      const data = parse(emailBody, request.body);
      success(response, await this.auth.requestEmail(purpose, data.email));
    };

  verify = async (request: Request, response: Response) => {
    const session = this.sessionHttp.session(request);
    this.limits.scoped("TOKEN", session.id, request, response);
    const token = readToken(parse(tokenBody, request.body).token);
    if (!token) throw invalidToken();
    success(response, await this.auth.verify(token));
  };

  login = async (request: Request, response: Response) => {
    const data = parse(loginBody, request.body);
    this.limits.scoped("CREDENTIALS", data.email, request, response);
    const result = await this.auth.login(
      data.email,
      data.password,
      this.sessionHttp.session(request),
    );
    this.sessionHttp.rotate(response, result.session);
    success(response, result.data);
  };

  logout = async (request: Request, response: Response) => {
    const data = await this.auth.logout(this.sessionHttp.session(request));
    this.sessionHttp.clear(response);
    success(response, data);
  };

  reset = async (request: Request, response: Response) => {
    const session = this.sessionHttp.session(request);
    this.limits.scoped("TOKEN", session.id, request, response);
    const data = parse(resetBody, request.body);
    const token = readToken(data.token);
    if (!token) throw invalidToken();
    this.limits.scoped("CREDENTIALS", token, request, response);
    const result = await this.auth.reset(token, data.new_password);
    if (session.principal?.userId === result.userId)
      this.sessionHttp.clear(response);
    success(response, result.data);
  };

  change = async (request: Request, response: Response) => {
    const session = this.sessionHttp.session(request);
    const scope = session.principal?.userId ?? session.id;
    this.limits.scoped("WRITES", scope, request, response);
    this.limits.scoped("CREDENTIALS", scope, request, response);
    const data = parse(changeBody, request.body);
    const result = await this.auth.change(
      session,
      data.current_password,
      data.new_password,
    );
    if (result.session) this.sessionHttp.rotate(response, result.session);
    else this.sessionHttp.clear(response);
    success(response, result.data);
  };
}
