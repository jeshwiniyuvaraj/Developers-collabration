import { fileURLToPath } from "node:url";
import express from "express";
import type { Request, Response } from "express";
import helmet from "helmet";
import type { Pool } from "pg";
import type { Config } from "./config/env.ts";
import { GitHubClient } from "./integrations/github/github.client.ts";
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
import { GitHubIdentity } from "./modules/auth/github-identity.ts";
import { SessionHttp } from "./modules/auth/session.http.ts";
import { Sessions } from "./modules/auth/session.service.ts";
import { ProfileController } from "./modules/profile/profile.controller.ts";
import { ProfileRepository } from "./modules/profile/profile.repository.ts";
import { profileRoutes } from "./modules/profile/profile.routes.ts";
import { ProfileService } from "./modules/profile/profile.service.ts";
import { projectsController } from "./modules/projects/projects.controller.ts";
import { projectsRoutes } from "./modules/projects/projects.routes.ts";
import { GitHubConnection } from "./modules/repositories/github-connection.service.ts";
import { githubWebhook } from "./modules/repositories/github-webhook.ts";
import { repositoryRoutes } from "./modules/repositories/repositories.routes.ts";
import { RepositoryScope } from "./modules/repositories/repositories.scope.ts";
import { Repositories } from "./modules/repositories/repositories.service.ts";
import { GitHubWorker } from "./workers/github-worker.ts";
import { ProjectsService } from "./modules/projects/projects.service.ts";
import type { ProjectIntegrations } from "./modules/projects/projects.service.ts";
import { TasksRepository } from "./modules/tasks/tasks.repository.ts";
import { TasksService } from "./modules/tasks/tasks.service.ts";
import { SprintsService } from "./modules/tasks/sprints.service.ts";
import { TaskScope } from "./modules/tasks/tasks.scope.ts";
import { tasksController } from "./modules/tasks/tasks.controller.ts";
import { tasksRoutes } from "./modules/tasks/tasks.routes.ts";
import { taskFacts } from "./modules/tasks/task-facts.ts";
import { canCreateProject } from "./modules/projects/projects.policy.ts";
import { InvitationService } from "./modules/workspaces/invitations.service.ts";
import { workspaceController } from "./modules/workspaces/workspaces.controller.ts";
import { WorkspaceCursors } from "./modules/workspaces/workspaces.cursor.ts";
import { workspaceRoutes } from "./modules/workspaces/workspaces.routes.ts";
import { WorkspaceService } from "./modules/workspaces/workspaces.service.ts";
import { workspaceStore } from "./modules/workspaces/workspaces.store.ts";
import { ReviewRepository } from "./modules/reviews/reviews.repository.ts";
import { reviewFacts } from "./modules/reviews/review-facts.ts";
import { Reviews } from "./modules/reviews/reviews.service.ts";
import { ReviewSubmissions } from "./modules/reviews/review-submissions.service.ts";
import { reviewRoutes } from "./modules/reviews/reviews.routes.ts";
import { Channels } from "./modules/channels/channels.service.ts";
import { channelRoutes } from "./modules/channels/channels.routes.ts";
import { ChatSockets } from "./realtime/chat-sockets.ts";

export async function assertRuntimeDatabase(pool: Pool) {
  const { rows } = await pool.query<{ ready: boolean }>(
    `WITH permissions (name, actions, updates) AS (
       VALUES
         ('users', 'SELECT INSERT', ARRAY['password_hash', 'verified_at', 'updated_at']),
         ('profiles', 'SELECT INSERT', ARRAY['display_name', 'bio', 'avatar_url', 'github_url', 'updated_at']),
         ('skills', 'SELECT INSERT', ARRAY[]::text[]),
         ('profile_skills', 'SELECT INSERT DELETE', ARRAY[]::text[]),
         ('sessions', 'SELECT INSERT DELETE', ARRAY['expire']),
         ('auth_tokens', 'SELECT INSERT DELETE', ARRAY['used_at', 'revoked_at']),
         ('workspaces', 'SELECT INSERT', ARRAY['name', 'name_key', 'slug', 'updated_at']),
         ('workspace_members', 'SELECT INSERT DELETE', ARRAY['role', 'updated_at']),
         ('teams', 'SELECT INSERT DELETE', ARRAY['name', 'name_key', 'description', 'updated_at']),
         ('team_members', 'SELECT INSERT DELETE', ARRAY[]::text[]),
         ('invitations', 'SELECT INSERT DELETE', ARRAY['invited_by', 'token_hash', 'status', 'updated_at', 'issued_at', 'expires_at', 'resolved_at']),
         ('workspace_activity', 'SELECT INSERT DELETE', ARRAY[]::text[]),
         ('projects', 'SELECT INSERT', ARRAY['name', 'name_key', 'description', 'deadline', 'status', 'updated_at', 'archived_at']),
         ('project_members', 'SELECT INSERT DELETE', ARRAY['role', 'updated_at']),
         ('milestones', 'SELECT INSERT', ARRAY['title', 'due_date', 'status', 'updated_at']),
         ('sprints', 'SELECT INSERT', ARRAY['name', 'start_date', 'end_date', 'status', 'version', 'updated_at',
           'closed_at', 'closed_completed_task_count', 'closed_total_eligible_task_count']),
         ('tasks', 'SELECT INSERT', ARRAY['sprint_id', 'assignee_id', 'title', 'title_key', 'description', 'status',
           'priority', 'due_date', 'position', 'version', 'updated_at', 'deleted_at']),
         ('task_events', 'SELECT INSERT', ARRAY[]::text[]),
         ('github_installations', 'SELECT INSERT', ARRAY['account_login','access_status','access_epoch','last_verified_at','updated_at']),
         ('repositories', 'SELECT INSERT', ARRAY['full_name','visibility','access_status','projection_revision','sync_status','sync_checkpoint','sync_lease_token','coverage_gap']),
         ('commits', 'SELECT INSERT', ARRAY['author_github_id','last_synced_at']),
         ('pull_requests', 'SELECT INSERT', ARRAY['state','provider_updated_at','last_synced_at']),
         ('webhook_deliveries', 'SELECT INSERT', ARRAY['payload','status','lease_token','access_gate_pending','work_checkpoint']),
         ('github_connection_states', 'SELECT INSERT DELETE', ARRAY[]::text[]),
         ('github_user_links', 'SELECT INSERT DELETE', ARRAY['credential','expires_at','generation']),
         ('github_user_link_states', 'SELECT INSERT DELETE', ARRAY['consumed_at']),
         ('review_assignments', 'SELECT INSERT DELETE', ARRAY[]::text[]),
         ('review_events', 'SELECT INSERT', ARRAY['state','body','synced_at','original_state','actor_id']),
         ('review_coverage', 'SELECT INSERT', ARRAY['head_sha','base_sha','complete','observed_at']),
         ('review_submissions', 'SELECT INSERT', ARRAY['status','dispatch_until','provider_id','provider_review_id','updated_at']),
         ('channels','SELECT INSERT',ARRAY['archived_at','archived_by','last_change_seq']),
         ('channel_members','SELECT INSERT DELETE',ARRAY[]::text[]),
         ('messages','SELECT INSERT',ARRAY['body','snippet_language','edited_at','deleted_at','version','change_seq'])
     )
     SELECT NOT r.rolsuper
       AND has_schema_privilege(current_user, to_regnamespace('codesync'), 'USAGE')
       AND NOT has_schema_privilege(current_user, to_regnamespace('codesync'), 'CREATE')
       AND NOT EXISTS (
         SELECT 1 FROM permissions p
         CROSS JOIN LATERAL (SELECT to_regclass('codesync.' || p.name) AS relation) t
         WHERE t.relation IS NULL
           OR EXISTS (SELECT 1 FROM unnest(string_to_array(p.actions, ' ')) AS action
                      WHERE has_table_privilege(current_user, t.relation, action) IS DISTINCT FROM true)
           OR EXISTS (SELECT 1 FROM unnest(p.updates) AS column_name
                      WHERE has_column_privilege(current_user, t.relation, column_name, 'UPDATE') IS DISTINCT FROM true)
       ) AS ready
     FROM pg_catalog.pg_roles r WHERE r.rolname = current_user`,
  );
  if (!rows[0]?.ready) throw unavailable();
}

export async function createApp(
  config: Config,
  pool: Pool,
  log: Audit = audit,
  projectIntegrations?: ProjectIntegrations,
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
          connectSrc: ["'self'", config.PUBLIC_ORIGIN.replace(/^http/, "ws")],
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
    (scope) => chatSockets.sessionsChanged(scope),
  );
  const profile = new ProfileService(
    new ProfileRepository(pool),
    config.AVATAR_ORIGINS,
  );

  const cursors = new WorkspaceCursors(config.SESSION_SECRET);
  const store = workspaceStore(pool);
  const projects = new ProjectsService(pool, sessions, cursors, log, {
    ...projectIntegrations,
    async cleanup(client, scope, target, actor) {
      await client.query(
        `DELETE FROM codesync.review_assignments a USING codesync.pull_requests p,codesync.repositories r
        WHERE a.pull_request_id=p.id AND p.repository_id=r.id
          AND (r.workspace_id,r.project_id,a.reviewer_id)=($1,$2,$3)`,
        [scope.workspace_id, scope.id, target],
      );
      const count = await new TasksRepository(client).clearAssignee(
        scope.id,
        target,
      );
      const notify = await projectIntegrations?.cleanup?.(
        client,
        scope,
        target,
        actor,
      );
      return () => {
        if (count)
          log("task_assignment_cleanup", {
            workspace_id: scope.workspace_id,
            project_id: scope.id,
            actor_id: actor,
            user_id: target,
            task_count: count,
            occurred_at: new Date().toISOString(),
          });
        notify?.();
      };
    },
  });
  const taskScope = new TaskScope(pool, projects);
  const channels = new Channels(
    pool,
    sessions,
    projects,
    config.SESSION_SECRET,
  );
  const chatSockets = new ChatSockets(
    channels,
    sessionHttp,
    limits,
    config.PUBLIC_ORIGIN,
    log,
  );
  const github = await GitHubClient.create(config);
  const repositoryScope = new RepositoryScope(pool, projects, sessions);
  const repositories = new Repositories(
    pool,
    repositoryScope,
    cursors,
    config.SESSION_SECRET,
    github,
  );
  const githubConnection = new GitHubConnection(
    pool,
    repositoryScope,
    config.GITHUB_APP_ID,
    github,
  );
  const githubRoutes = repositoryRoutes(
    repositories,
    githubConnection,
    sessionHttp,
    limits,
    config.PUBLIC_ORIGIN,
  );
  const reviewGitHub = config.GITHUB_REVIEWS_ENABLED ? github : undefined;
  const identity = new GitHubIdentity(
    pool,
    sessions,
    config.GITHUB_REVIEW_CREDENTIAL_KEY,
    reviewGitHub,
  );
  const reviews = new Reviews(
    repositoryScope,
    projects,
    repositories,
    cursors,
    reviewGitHub,
  );
  const submissions = new ReviewSubmissions(
    pool,
    reviews,
    identity,
    log,
    config.SESSION_SECRET,
  );
  const review = reviewRoutes(
    reviews,
    submissions,
    identity,
    sessionHttp,
    limits,
  );
  const githubWorker = github
    ? new GitHubWorker(
        pool,
        github,
        repositories,
        log,
        config.GITHUB_REVIEWS_ENABLED,
      )
    : undefined;
  const tasks = new TasksService(taskScope, cursors, log);
  const sprints = new SprintsService(taskScope, cursors, log);
  const workspaces = new WorkspaceService(
    store,
    cursors,
    config,
    log,
    async (client, workspace, target, actor) => {
      await client.query(
        "DELETE FROM codesync.channel_members WHERE workspace_id=$1 AND user_id=$2",
        [workspace, target],
      );
      return projects.beforeWorkspaceExit(client, workspace, target, actor);
    },
  );
  const unlistenWorkspace = workspaces.subscribe((change) =>
    channels.signalWorkspace(change.workspace_id, change.user_id),
  );
  const unlistenProject = projects.subscribe((change) =>
    channels.signalWorkspace(change.workspace_id, change.user_id),
  );
  const invitations = new InvitationService(
    store,
    cursors,
    config,
    delivery,
    workspaces,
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
  app.use(
    "/api/v1",
    githubWebhook(
      pool,
      config.GITHUB_WEBHOOK_SECRET,
      log,
      config.GITHUB_REVIEWS_ENABLED,
    ),
    review.callbacks,
    githubRoutes.callback,
  );
  app.use("/api/v1", sessionHttp.originPolicy);
  app.use("/api/v1", githubRoutes.router);
  app.use("/api/v1", review.router);
  app.use("/api/v1", channelRoutes(channels, sessionHttp, limits));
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
  app.use(
    "/api/v1",
    workspaceRoutes(
      workspaceController(
        workspaces,
        invitations,
        sessionHttp,
        limits,
        canCreateProject,
      ),
      sessionHttp,
      limits,
    ),
  );
  app.use(
    "/api/v1",
    projectsRoutes(
      projectsController(projects, sessionHttp, limits),
      sessionHttp,
      limits,
    ),
  );
  app.use(
    "/api/v1",
    tasksRoutes(
      tasksController(tasks, sprints, sessionHttp, limits),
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
      [
        "/",
        "/auth",
        "/auth/:screen",
        "/profile",
        "/profile/:screen",
        "/workspaces",
        "/workspaces/:id",
        "/workspaces/:id/:screen",
        "/workspaces/:id/teams/:teamId",
        "/invitations/:id",
        "/projects",
        "/projects/:id",
        "/projects/:id/:section",
        "/tasks",
        "/tasks/:id",
        "/repositories",
        "/repositories/:id",
        "/reviews",
        "/reviews/:id",
        "/channels",
        "/channels/:id",
      ],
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
    workspaces,
    projects,
    attachChat: chatSockets.attach.bind(chatSockets),
    stopChat: chatSockets.shutdown.bind(chatSockets),
    taskFacts: taskFacts(pool, projects),
    reviewFacts: reviewFacts(repositoryScope),
    cleanup: () => authRepository.cleanup(config.AUTH_TOKEN_RETENTION_SECONDS),
    cleanupWorkspaces: () => invitations.cleanup(),
    cleanupGitHub: () =>
      Promise.all([
        githubConnection.cleanup(),
        githubWorker?.cleanup(),
        identity.cleanup(),
        new ReviewRepository(pool).expire(),
      ]),
    startGitHubWorker: () => githubWorker?.start(),
    close: async () => {
      unlistenWorkspace();
      unlistenProject();
      chatSockets.shutdown();
      await Promise.all([delivery.close(), githubWorker?.close()]);
    },
  };
}
