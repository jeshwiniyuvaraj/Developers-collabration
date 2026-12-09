import { fileURLToPath } from "node:url";
import express from "express";
import type { Request, Response } from "express";
import helmet from "helmet";
import type { Pool } from "pg";
import type { Config } from "./config/env.ts";
import { Delivery } from "./integrations/mail/delivery.ts";
import { smtpTransport } from "./integrations/mail/smtp.ts";
import { errors, HttpError, unavailable } from "./middleware/errors.ts";
import { RateLimits } from "./middleware/rate.ts";
import { audit, requestMetadata, success } from "./middleware/request.ts";
import type { Audit } from "./middleware/request.ts";
import { bodyless, route } from "./middleware/route.ts";
import { AuthController } from "./modules/auth/auth.controller.ts";
import { opaqueSecret, PasswordWork } from "./modules/auth/auth.crypto.ts";
import { AuthRepository } from "./modules/auth/auth.repository.ts";
import { authRoutes } from "./modules/auth/auth.routes.ts";
import { AuthService } from "./modules/auth/auth.service.ts";
import { SessionHttp } from "./modules/auth/session.http.ts";
import { Sessions } from "./modules/auth/session.service.ts";
import { ProfileController } from "./modules/profile/profile.controller.ts";
import { ProfileRepository } from "./modules/profile/profile.repository.ts";
import { profileRoutes } from "./modules/profile/profile.routes.ts";
import { ProfileService } from "./modules/profile/profile.service.ts";

export async function assertRuntimeDatabase(pool: Pool) {
  const { rows } = await pool.query<{ ready: boolean }>(
    `SELECT NOT r.rolsuper
       AND has_table_privilege(current_user, 'codesync.sessions', 'SELECT')
       AND has_table_privilege(current_user, 'codesync.sessions', 'INSERT')
       AND has_table_privilege(current_user, 'codesync.sessions', 'DELETE')
       AND NOT has_schema_privilege(current_user, 'codesync', 'CREATE') AS ready
     FROM pg_catalog.pg_roles r WHERE r.rolname = current_user`,
  );
  if (!rows[0]?.ready) throw unavailable();
}

export async function createApp(
  config: Config,
  pool: Pool,
  log: Audit = audit,
) {
  const app = express();
  const secure = config.NODE_ENV === "production";
  app.disable("x-powered-by");
  app.enable("case sensitive routing");
  app.enable("strict routing");
  app.set("query parser", "simple");
  app.set(
    "trust proxy",
    config.TRUSTED_PROXY_CIDRS.length ? config.TRUSTED_PROXY_CIDRS : false,
  );
  app.use(requestMetadata(log));
  app.use(
    helmet({
      referrerPolicy: { policy: "no-referrer" },
      strictTransportSecurity: secure ? undefined : false,
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          imgSrc: ["'self'", ...config.AVATAR_ORIGINS],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          connectSrc: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
          upgradeInsecureRequests: secure ? [] : null,
        },
      },
    }),
  );
  app.use("/api", (_request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    next();
  });

  const authRepository = new AuthRepository(pool);
  const password = new PasswordWork(config.HASH_CONCURRENCY);
  const dummyHash = await password.hash(opaqueSecret());
  const delivery = new Delivery(config, smtpTransport(config), log);
  const sessions = new Sessions(authRepository, config);
  const sessionHttp = new SessionHttp(sessions, config.PUBLIC_ORIGIN, secure);
  const limits = new RateLimits(config);
  const auth = new AuthService(
    authRepository,
    sessions,
    password,
    dummyHash,
    delivery,
    config,
    log,
  );
  const profile = new ProfileService(
    new ProfileRepository(pool),
    config.AVATAR_ORIGINS,
  );

  app.get(
    "/health/live",
    route("/health/live"),
    bodyless,
    (_request: Request, response: Response) =>
      success(response, { status: "ok" }),
  );
  app.get(
    "/health/ready",
    route("/health/ready"),
    limits.network("READS"),
    bodyless,
    async (_request: Request, response: Response) => {
      try {
        await assertRuntimeDatabase(pool);
      } catch {
        throw unavailable();
      }
      success(response, { status: "ready" });
    },
  );
  app.use("/api/v1", sessionHttp.originPolicy);
  app.use(
    "/api/v1/auth",
    authRoutes(
      new AuthController(auth, sessionHttp, limits),
      sessionHttp,
      limits,
    ),
  );
  app.use(
    "/api/v1/profile",
    profileRoutes(
      new ProfileController(
        profile,
        sessionHttp,
        sessions,
        limits,
        config.AVATAR_ORIGINS,
      ),
      sessionHttp,
      limits,
    ),
  );
  app.use("/api", () => {
    throw new HttpError(404, "NOT_FOUND", "This endpoint is unavailable.");
  });

  if (secure) {
    const web = fileURLToPath(new URL("../../frontend/dist/", import.meta.url));
    app.use(express.static(web, { index: false, maxAge: "1h" }));
    app.get(
      ["/", "/auth", "/auth/:screen", "/profile", "/profile/:screen"],
      (_request, response) => {
        response.setHeader("Cache-Control", "no-store");
        response.sendFile("index.html", { root: web });
      },
    );
  }
  app.use(() => {
    throw new HttpError(404, "NOT_FOUND", "This page is unavailable.");
  });
  app.use(errors);
  return {
    app,
    sessions,
    cleanup: () => authRepository.cleanup(config.AUTH_TOKEN_RETENTION_SECONDS),
    close: () => delivery.close(),
  };
}
