import type { PoolClient } from "pg";
import { z } from "zod";
import type { GitHubClient } from "../../integrations/github/github.client.ts";
import {
  accessRevoked,
  upstreamError,
} from "../../integrations/github/github.client.ts";
import { pull } from "../../integrations/github/github.schema.ts";
import { HttpError, unavailable } from "../../middleware/errors.ts";
import type { ProjectsService } from "../projects/projects.service.ts";
import { missingRepository } from "../repositories/repositories.scope.ts";
import type {
  RepositoryActor,
  RepositoryScope,
} from "../repositories/repositories.scope.ts";
import type { Repositories } from "../repositories/repositories.service.ts";
import {
  fullName,
  providerAllowed,
  providerPath,
  pullSummary,
  RepositoryStore,
} from "../repositories/repositories.store.ts";
import type {
  PullRow,
  RepositoryRow,
} from "../repositories/repositories.store.ts";
import type {
  Pagination,
  WorkspaceCursors,
} from "../workspaces/workspaces.cursor.ts";
import { ReviewRepository } from "./reviews.repository.ts";
import { patchProblem } from "./review-patch.ts";
import type { Receipt } from "./reviews.repository.ts";
import { providerFiles } from "./reviews.schema.ts";
import type { QueueQuery } from "./reviews.schema.ts";

export const actionDenied = () =>
  new HttpError(
    403,
    "PROJECT_ACTION_DENIED",
    "You cannot perform this review action.",
  );
export const archived = () =>
  new HttpError(409, "PROJECT_ARCHIVED", "This project has been archived.");
export const closed = () =>
  new HttpError(409, "PR_NOT_OPEN", "This pull request is no longer open.");
export const stale = () =>
  new HttpError(
    409,
    "REVIEW_REVISION_STALE",
    "The comparison changed. Refresh the pull request and changed files.",
  );
type Context = { pull: PullRow; repo: RepositoryRow; manager: boolean };
const detailSchema = pull.extend({
  changed_files: z.number().int().nonnegative().optional(),
});
const fileStatuses = new Set([
  "added",
  "removed",
  "modified",
  "renamed",
  "copied",
  "changed",
  "unchanged",
]);

function reviewFreshness(
  row: { complete: boolean; observed_at: Date | null } | undefined,
) {
  const as_of = row?.observed_at ?? null;
  return {
    state: row?.complete
      ? "current"
      : !as_of
        ? "unavailable"
        : Date.now() - as_of.getTime() > 86_400_000
          ? "stale"
          : "partial",
    as_of,
  };
}

export function publicReceipt(row: Receipt) {
  const status = row.status;
  return {
    id: row.id,
    pull_request_id: row.pull_request_id,
    operation: row.operation,
    status,
    created_at: row.created_at,
    updated_at: row.updated_at,
    failure_code: row.failure_code,
    revision_observation: row.revision_observation,
    result:
      status === "confirmed"
        ? {
            provider_id: row.provider_id,
            actor_github_id: row.github_actor_id,
            submitted_at: row.provider_submitted_at,
            confirmed_state: row.result_state,
            commit_sha: row.result_commit_sha,
          }
        : null,
  };
}

export class Reviews {
  readonly scopes: RepositoryScope;
  private readonly projects: ProjectsService;
  private readonly repositories: Repositories;
  private readonly cursors: WorkspaceCursors;
  readonly github: GitHubClient | undefined;
  constructor(
    scopes: RepositoryScope,
    projects: ProjectsService,
    repositories: Repositories,
    cursors: WorkspaceCursors,
    github: GitHubClient | undefined,
  ) {
    this.scopes = scopes;
    this.projects = projects;
    this.repositories = repositories;
    this.cursors = cursors;
    this.github = github;
  }

  async resolve(
    client: PoolClient,
    actor: RepositoryActor,
    id: string,
    mode: "read" | "write" = "read",
  ): Promise<Context> {
    const store = new RepositoryStore(client);
    const pull = await store.pull(id);
    if (!pull) throw missingRepository();
    const hint = await store.find(pull.repository_id);
    if (!hint) throw missingRepository();
    // First establish visibility and provider scope before emitting lifecycle errors.
    const visible = await this.scopes.project(client, hint, actor, "read");
    if (!providerAllowed(hint)) throw missingRepository();
    actor.budget(hint.workspace_id);
    if (mode === "read")
      return { pull, repo: hint, manager: visible.access.manager };
    const target = { workspace_id: hint.workspace_id, id: hint.project_id };
    const { access } = await this.projects.requireWriteEligibility(
      client,
      target,
      actor,
    );
    const current = await this.current(client, hint);
    const lockedPull = await store.pull(id);
    if (!lockedPull || lockedPull.repository_id !== current.id)
      throw missingRepository();
    if (lockedPull.state !== "open") throw closed();
    return { pull: lockedPull, repo: current, manager: access.manager };
  }

  async current(client: PoolClient, before: RepositoryRow) {
    await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [
      before.github_installation_id,
    ]);
    const current = await new RepositoryStore(client).find(before.id);
    if (
      !current ||
      !providerAllowed(current) ||
      current.access_epoch !== before.access_epoch ||
      current.github_installation_id !== before.github_installation_id
    )
      throw missingRepository();
    return current;
  }

  compareAccess(before: Context, after: Context) {
    if (
      after.repo.access_epoch !== before.repo.access_epoch ||
      after.repo.github_repo_id !== before.repo.github_repo_id
    )
      throw missingRepository();
  }

  async queue(actor: RepositoryActor, query: QueueQuery) {
    return this.scopes.transaction(async (client) => {
      await this.scopes.project(client, query, actor, "read");
      actor.budget(query.workspace_id);
      const repo = query.repository_id
        ? await new RepositoryStore(client).find(query.repository_id)
        : undefined;
      if (
        query.repository_id &&
        (!repo ||
          repo.workspace_id !== query.workspace_id ||
          repo.project_id !== query.project_id ||
          !providerAllowed(repo))
      )
        throw missingRepository();
      const repoState = await client.query<{
        count: number;
        usable: number;
        partial: number;
        as_of: Date | null;
      }>(
        `
        SELECT count(*)::int AS count,
          count(*) FILTER (WHERE r.last_verified_at>statement_timestamp()-interval '60 seconds')::int AS usable,
          count(*) FILTER (WHERE r.coverage_gap OR r.sync_status<>'synced')::int AS partial,max(r.synced_at) AS as_of
        FROM codesync.repositories r JOIN codesync.github_installations i ON (i.workspace_id,i.id)=(r.workspace_id,r.installation_id)
        WHERE (r.workspace_id,r.project_id)=($1,$2) AND ($3::uuid IS NULL OR r.id=$3)
          AND r.access_status='allowed' AND i.access_status='allowed' AND NOT EXISTS (
            SELECT 1 FROM codesync.webhook_deliveries w WHERE w.access_gate_pending AND w.github_installation_id=i.github_installation_id
            AND (w.github_repo_id IS NULL OR w.github_repo_id=r.github_repo_id))`,
        [query.workspace_id, query.project_id, query.repository_id ?? null],
      );
      const coverage = repoState.rows[0];
      const page = await this.cursors.page(
        [
          "reviews",
          actor.principal.userId,
          JSON.stringify({ ...query, cursor: undefined }),
        ],
        query,
        async (after, count) =>
          (
            await new ReviewRepository(client).queue(
              actor.principal.userId,
              query,
              after,
              count,
            )
          ).map((row) => ({
            item: {
              pull_request: pullSummary(row),
              repository: { id: row.repository_id, full_name: row.full_name },
              assigned_reviewers: row.reviewers.slice(0, 3),
              has_more_reviewers: row.reviewers.length > 3,
              review_status: row.review_status,
              reviewed_head_sha: row.complete ? row.head_sha : null,
              latest_activity_at: row.latest_activity_at,
              pending_my_review: row.pending_my_review,
              freshness: reviewFreshness(row),
            },
            position: { key: row.activity_key, id: row.id },
          })),
        true,
      );
      return {
        ...page,
        freshness: {
          state:
            coverage?.count && !coverage.usable
              ? "unavailable"
              : coverage &&
                  (coverage.usable < coverage.count || coverage.partial)
                ? "partial"
                : "current",
          as_of: coverage?.as_of ?? null,
        },
      };
    });
  }

  private async authorizedRead<T>(
    actor: RepositoryActor,
    id: string,
    read: (client: PoolClient, scope: Context) => Promise<T>,
  ) {
    const before = await this.scopes.transaction((client) =>
      this.resolve(client, actor, id),
    );
    const needsCheck =
      Date.now() - before.repo.last_verified_at.getTime() > 60_000;
    const provider = needsCheck
      ? await this.repositories.canonical(before.repo)
      : undefined;
    if (needsCheck && !provider) throw missingRepository();
    return this.scopes.transaction(async (client) => {
      const locked = await this.current(client, before.repo);
      const after = await this.resolve(client, actor, id);
      this.compareAccess(before, after);
      if (
        provider &&
        !(await new RepositoryStore(client).observe(locked, provider))
      )
        throw unavailable();
      return read(client, after);
    });
  }

  async history(actor: RepositoryActor, id: string, options: Pagination) {
    return this.authorizedRead(actor, id, async (client, scope) => {
      const store = new ReviewRepository(client);
      const found = await this.cursors.page(
        [
          "review-history",
          actor.principal.userId,
          id,
          String(options.limit ?? 25),
        ],
        options,
        async (after, count) =>
          (await store.history(id, after, count)).map(
            ({ history_key, ...item }) => ({
              item,
              position: { key: history_key, id: item.id },
            }),
          ),
        true,
      );
      const assignments = await store.assignments(id);
      const summary = await store.summary(actor.principal.userId, id);
      const writable = !scope.repo.archived_at && scope.pull.state === "open";
      return {
        ...found,
        pull_request: pullSummary(scope.pull),
        repository: {
          id: scope.repo.id,
          full_name: scope.repo.full_name,
          project_id: scope.repo.project_id,
          workspace_id: scope.repo.workspace_id,
        },
        assignments,
        archived: Boolean(scope.repo.archived_at),
        review_status: {
          state: summary?.review_status ?? "unknown",
          reviewed_head_sha: summary?.complete ? scope.pull.head_sha : null,
          freshness: reviewFreshness(summary),
          pending_my_review: summary?.pending_my_review ?? null,
        },
        actions: {
          assign: writable && scope.manager,
          comment: writable,
          review:
            writable &&
            assignments.some(
              (row) => row.reviewer_id === actor.principal.userId,
            ),
          files: !scope.repo.archived_at,
        },
        unresolved: (await store.unresolved(id, actor.principal.userId)).map(
          publicReceipt,
        ),
      };
    });
  }

  async assignment(
    actor: RepositoryActor,
    id: string,
    target: string,
    remove: boolean,
  ) {
    const before = await this.scopes.transaction((client) =>
      this.resolve(client, actor, id),
    );
    if (!before.manager) throw actionDenied();
    if (before.repo.archived_at) throw archived();
    if (before.pull.state !== "open") throw closed();
    if (Date.now() - before.repo.last_verified_at.getTime() > 60_000)
      await this.authorizedRead(actor, id, async () => undefined);
    return this.scopes.transaction(async (client) => {
      const { pull, repo, manager } = await this.resolve(
        client,
        actor,
        id,
        "write",
      );
      if (repo.access_epoch !== before.repo.access_epoch)
        throw missingRepository();
      if (!manager) throw actionDenied();
      if (
        !(await this.projects.isCurrentAssignee(
          client,
          { workspace_id: repo.workspace_id, id: repo.project_id },
          target,
        ))
      )
        throw missingRepository();
      const store = new ReviewRepository(client);
      const existing = await store.assignments(id);
      const prior = existing.find((row) => row.reviewer_id === target);
      if (remove) {
        await store.changeAssignment(id, target, actor.principal.userId, true);
        return { created: false, item: null };
      }
      if (prior) return { created: false, item: prior };
      if (existing.length >= 10)
        throw new HttpError(
          409,
          "REVIEWER_LIMIT_REACHED",
          "This pull request has reached its reviewer limit.",
        );
      if (
        pull.author_github_id &&
        (
          await client.query(
            "SELECT 1 FROM codesync.github_user_links WHERE user_id=$1 AND github_user_id=$2",
            [target, pull.author_github_id],
          )
        ).rowCount
      )
        throw new HttpError(
          409,
          "REVIEWER_INELIGIBLE",
          "The pull request author cannot be assigned.",
        );
      await store.changeAssignment(id, target, actor.principal.userId, false);
      return {
        created: true,
        item: (await store.assignments(id)).find(
          (row) => row.reviewer_id === target,
        ),
      };
    });
  }

  async live(scope: Context) {
    if (scope.repo.archived_at) throw archived();
    const provider = await this.repositories.canonical(scope.repo);
    if (!provider) throw accessRevoked();
    return providerPath(fullName(provider));
  }

  async comparison(scope: Context, path: string) {
    const github = this.github;
    if (!github) throw unavailable();
    const value = (
      await github.get(
        scope.repo.github_installation_id,
        path + "/pulls/" + scope.pull.number,
        detailSchema,
        {},
        scope.repo.github_repo_id,
      )
    ).value;
    if (
      value.id !== scope.pull.github_pr_id ||
      value.number !== scope.pull.number
    )
      throw upstreamError();
    return value;
  }

  async files(actor: RepositoryActor, id: string, options: Pagination) {
    const scope = await this.scopes.transaction((client) =>
      this.resolve(client, actor, id),
    );
    const github = this.github;
    if (!github) throw unavailable();
    const limit = options.limit ?? 25;
    const path = await this.live(scope);
    let observed: Awaited<ReturnType<Reviews["comparison"]>> | undefined;
    let partial = false;
    let reason: string | null = null;
    const page = await this.cursors.page(
      ["review-files", actor.principal.userId, id, String(limit)],
      options,
      async (cursor) => {
        const before = await this.comparison(scope, path);
        const stamp = before.head.sha + ":" + before.base.sha;
        const [priorHead, priorBase, previous] = cursor?.key.split(":") ?? [];
        if (cursor && priorHead + ":" + priorBase !== stamp) throw stale();
        const pageNumber = Number(previous ?? 0) + 1;
        const result = await github.get(
          scope.repo.github_installation_id,
          path + "/pulls/" + scope.pull.number + "/files",
          providerFiles,
          { page: String(pageNumber), per_page: String(limit) },
          scope.repo.github_repo_id,
        );
        observed = await this.comparison(scope, path);
        if (observed.head.sha + ":" + observed.base.sha !== stamp)
          throw stale();
        const count = (pageNumber - 1) * limit + result.value.length;
        const more =
          result.more && count < 3000 && result.value.length === limit;
        partial =
          (result.more && !more) ||
          (!more &&
            observed.changed_files !== undefined &&
            count < observed.changed_files);
        reason = partial
          ? count >= 3000
            ? "provider_file_cap"
            : "incomplete_page_chain"
          : null;
        let bytes = 0;
        const rows = result.value.map((file) => {
          const patchBytes = Buffer.byteLength(file.patch ?? "");
          const capped = patchBytes > 65536 || bytes + patchBytes > 262144;
          const problem =
            !capped && file.patch !== undefined
              ? patchProblem(file.patch)
              : null;
          if (!capped && problem !== "invalid_patch") bytes += patchBytes;
          return {
            item: {
              ...file,
              previous_filename: file.previous_filename ?? null,
              status: fileStatuses.has(file.status) ? file.status : "unknown",
              patch:
                capped || problem === "invalid_patch"
                  ? null
                  : (file.patch ?? null),
              patch_availability:
                capped || problem
                  ? "partial"
                  : file.patch === undefined
                    ? "omitted"
                    : "available",
              unavailable_reason: capped
                ? "display_limit"
                : (problem ??
                  (file.patch === undefined ? "provider_omitted" : null)),
            },
            position: { id, key: stamp + ":" + pageNumber },
          };
        });
        const last = rows.at(-1);
        if (more && last) rows.push(last);
        return rows;
      },
      true,
    );
    return this.scopes.transaction(async (client) => {
      await this.current(client, scope.repo);
      const fresh = await this.resolve(client, actor, id);
      this.compareAccess(scope, fresh);
      if (fresh.repo.archived_at) throw archived();
      return {
        ...page,
        head_sha: observed?.head.sha,
        base_sha: observed?.base.sha,
        observed_at: new Date(),
        coverage: { state: partial ? "partial" : "available", reason },
      };
    });
  }

  async receipt(actor: RepositoryActor, id: string) {
    const row = await this.scopes.transaction((client) =>
      new ReviewRepository(client).receipt(id, actor.principal.userId),
    );
    if (!row) throw missingRepository();
    return this.authorizedRead(actor, row.pull_request_id, async (client) => {
      const current = await new ReviewRepository(client).receipt(
        id,
        actor.principal.userId,
      );
      if (!current) throw missingRepository();
      return publicReceipt(current);
    });
  }
}
