import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { transaction } from "../database/pool.ts";
import { GitHubFailure } from "../integrations/github/github.client.ts";
import type { GitHubClient } from "../integrations/github/github.client.ts";
import {
  branches,
  commits,
  providerId,
  pull,
  sha,
} from "../integrations/github/github.schema.ts";
import { HttpError } from "../middleware/errors.ts";
import type { Audit } from "../middleware/request.ts";
import type { Repositories } from "../modules/repositories/repositories.service.ts";
import {
  providerAllowed,
  providerPath,
  fullName,
  RepositoryStore,
} from "../modules/repositories/repositories.store.ts";
import type { RepositoryRow } from "../modules/repositories/repositories.store.ts";
import { ReviewRepository } from "../modules/reviews/reviews.repository.ts";
import { providerReview } from "../modules/reviews/reviews.schema.ts";
import { ReviewImport } from "../modules/reviews/review-import.ts";
import { ReviewReconciliation } from "../modules/reviews/review-reconciliation.ts";

type Delivery = {
  delivery_id: string;
  event: string;
  action: string | null;
  github_installation_id: string | null;
  github_repo_id: string | null;
  payload: unknown;
  lease_token: string;
  failure_count: number;
  received_at: Date;
  work_checkpoint: unknown;
};
const installationCheckpoint = z.strictObject({
  version: z.literal(1),
  after: z.uuid(),
  epoch: z.string().regex(/^\d+$/),
});
const lifecycleBatch = 100;
type Job = { id: string; sync_lease_token: string; sync_failures: number };
const checkpoint = z.object({
  stage: z.enum(["commits", "pulls", "open"]),
  page: z.number().int().min(1).max(20),
  head: sha.nullable(),
  cutoff: z.iso.datetime(),
  truncated: z.boolean(),
});
const simplePulls = z
  .array(
    pull
      .omit({ merged_at: true })
      .extend({ merged_at: z.iso.datetime().nullable().optional() }),
  )
  .max(100);
type Checkpoint = z.infer<typeof checkpoint>;
const delay = (failures: number) =>
  Math.min(900_000, 30_000 * 2 ** Math.min(failures, 5)) +
  Math.floor(Math.random() * 3000);
const unavailableAccess = (error: unknown) =>
  error instanceof HttpError && error.code === "REPOSITORY_ACCESS_REVOKED";
const permanent = (error: unknown) =>
  error instanceof GitHubFailure && !error.retryAt && error.status < 500;
const retryAt = (error: unknown, failures: number) =>
  new Date(
    Math.max(
      Date.now() + delay(failures),
      error instanceof GitHubFailure ? (error.retryAt ?? 0) : 0,
    ),
  );

export class GitHubWorker {
  private readonly pool: Pool;
  private readonly github: GitHubClient;
  private readonly repositories: Repositories;
  private readonly audit: Audit;
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;
  private readonly reviewImport: ReviewImport | undefined;
  private readonly reviewReconciliation: ReviewReconciliation | undefined;
  private readonly reviewAccessBackoff = new Map<string, number>();
  private nextReviewAccessCheck = 0;

  constructor(
    pool: Pool,
    github: GitHubClient,
    repositories: Repositories,
    audit: Audit,
    reviews = false,
  ) {
    this.pool = pool;
    this.github = github;
    this.repositories = repositories;
    this.audit = audit;
    this.reviewImport = reviews
      ? new ReviewImport(pool, github, repositories, audit)
      : undefined;
    this.reviewReconciliation = reviews
      ? new ReviewReconciliation(pool, github, repositories, audit)
      : undefined;
  }
  start() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.running) return;
      this.running = this.tick()
        .catch(() => this.audit("github_worker_failed"))
        .finally(() => {
          this.running = undefined;
        });
    }, 1000);
    this.timer.unref();
  }
  async close() {
    clearInterval(this.timer);
    this.timer = undefined;
    await this.running;
  }
  async tick() {
    await this.recoverExpired();
    const event = await this.claimDelivery();
    if (event) {
      try {
        await this.delivery(event);
      } catch (error) {
        await this.retryDelivery(event, error);
      }
    }
    const job = await this.claimRepository();
    if (job) {
      try {
        await this.sync(job);
      } catch (error) {
        await this.retryRepository(job, error);
      }
    }
    await this.reviewReconciliation?.tick();
    await this.reviewImport?.tick();
    if (this.reviewImport && this.nextReviewAccessCheck <= Date.now()) {
      this.nextReviewAccessCheck = Date.now() + 3000;
      await this.refreshReviewAccess();
    }
  }
  private async refreshReviewAccess() {
    const now = Date.now();
    for (const [id, expiry] of this.reviewAccessBackoff) {
      if (expiry <= now) this.reviewAccessBackoff.delete(id);
    }
    const {
      rows: [target],
    } = await this.pool.query<{ id: string }>(
      `
      SELECT r.id FROM codesync.repositories r JOIN codesync.github_installations i
        ON (i.workspace_id,i.id)=(r.workspace_id,r.installation_id)
      WHERE r.access_status='allowed' AND i.access_status='allowed'
        AND r.last_verified_at<=statement_timestamp()-interval '40 seconds'
        AND r.id<>ALL($1::uuid[]) AND EXISTS (
          SELECT 1 FROM codesync.pull_requests p WHERE p.repository_id=r.id)
        AND NOT EXISTS (SELECT 1 FROM codesync.webhook_deliveries w
          WHERE w.access_gate_pending AND w.github_installation_id=i.github_installation_id
            AND (w.github_repo_id IS NULL OR w.github_repo_id=r.github_repo_id))
      ORDER BY r.last_verified_at,r.id LIMIT 1`,
      [[...this.reviewAccessBackoff.keys()]],
    );
    const row =
      target && (await new RepositoryStore(this.pool).find(target.id));
    if (!row || !providerAllowed(row)) return;
    try {
      const provider = await this.repositories.canonical(row);
      if (!provider) throw new GitHubFailure(404);
      await transaction(this.pool, async (client) => {
        const current = await this.guard(client, row);
        if (
          current &&
          providerAllowed(current) &&
          current.access_epoch === row.access_epoch
        )
          await new RepositoryStore(client).observe(current, provider);
      });
    } catch (error) {
      if (this.reviewAccessBackoff.size < 1000)
        this.reviewAccessBackoff.set(
          row.id,
          Math.max(
            now + 60000,
            error instanceof GitHubFailure ? (error.retryAt ?? 0) : 0,
          ),
        );
    }
  }
  private async recoverExpired() {
    await this.pool.query(`WITH expired AS (
       SELECT delivery_id FROM codesync.webhook_deliveries WHERE status='processing'
         AND lease_expires_at<=statement_timestamp() ORDER BY lease_expires_at LIMIT 20 FOR UPDATE SKIP LOCKED
     ) UPDATE codesync.webhook_deliveries w SET failure_count=failure_count+1,
       status=CASE WHEN failure_count>=4 THEN 'failed' ELSE 'retry_scheduled' END,
       next_attempt_at=CASE WHEN failure_count>=4 THEN NULL ELSE statement_timestamp()+interval '30 seconds' END,
       completed_at=CASE WHEN failure_count>=4 THEN statement_timestamp() ELSE NULL END,
       lease_token=NULL,lease_expires_at=NULL,last_error_code='LEASE_EXPIRED',updated_at=statement_timestamp()
       FROM expired WHERE w.delivery_id=expired.delivery_id`);
    await this.pool.query(`WITH expired AS (
      SELECT id FROM codesync.repositories WHERE sync_status='syncing'
        AND sync_lease_expires_at<=statement_timestamp() ORDER BY sync_lease_expires_at LIMIT 20 FOR UPDATE SKIP LOCKED
    ) UPDATE codesync.repositories r SET sync_failures=sync_failures+1,
      sync_status=CASE WHEN sync_failures>=4 THEN 'failed' ELSE 'pending' END,
      sync_next_attempt_at=CASE WHEN sync_failures>=4 THEN NULL ELSE statement_timestamp()+interval '30 seconds' END,
      sync_lease_token=NULL,sync_lease_expires_at=NULL,last_sync_error_code='LEASE_EXPIRED',
      updated_at=statement_timestamp() FROM expired WHERE r.id=expired.id`);
  }
  private async claimDelivery() {
    return (
      await this.pool.query<Delivery>(
        `WITH target AS (
      SELECT delivery_id FROM codesync.webhook_deliveries WHERE status IN ('pending','retry_scheduled')
        AND next_attempt_at<=statement_timestamp()
      ORDER BY next_attempt_at,delivery_id LIMIT 1 FOR UPDATE SKIP LOCKED
    ) UPDATE codesync.webhook_deliveries w SET status='processing',lease_token=$1,
      lease_expires_at=statement_timestamp()+interval '60 seconds',attempt_count=attempt_count+1,updated_at=statement_timestamp()
      FROM target WHERE w.delivery_id=target.delivery_id RETURNING w.*`,
        [randomUUID()],
      )
    ).rows[0];
  }
  private async claimRepository() {
    return (
      await this.pool.query<Job>(
        `WITH target AS (
      SELECT r.id FROM codesync.repositories r
      JOIN codesync.projects p ON (p.workspace_id,p.id)=(r.workspace_id,r.project_id)
      JOIN codesync.github_installations i ON (i.workspace_id,i.id)=(r.workspace_id,r.installation_id)
      WHERE r.sync_status='pending' AND r.sync_next_attempt_at<=statement_timestamp()
        AND r.access_status='allowed' AND i.access_status='allowed' AND p.archived_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM codesync.webhook_deliveries w WHERE w.access_gate_pending
          AND w.github_installation_id=i.github_installation_id
          AND (w.github_repo_id IS NULL OR w.github_repo_id=r.github_repo_id))
      ORDER BY r.sync_next_attempt_at,r.id LIMIT 1 FOR UPDATE OF r SKIP LOCKED
    ) UPDATE codesync.repositories r SET sync_status='syncing',sync_lease_token=$1,
      sync_lease_expires_at=statement_timestamp()+interval '60 seconds',last_attempted_at=statement_timestamp()
      FROM target WHERE r.id=target.id RETURNING r.id,r.sync_lease_token,r.sync_failures`,
        [randomUUID()],
      )
    ).rows[0];
  }
  private async guard(client: PoolClient, row: RepositoryRow) {
    await client.query("SET LOCAL lock_timeout='1s'");
    await client.query(
      "SELECT id FROM codesync.workspaces WHERE id=$1 FOR UPDATE",
      [row.workspace_id],
    );
    await client.query(
      "SELECT id FROM codesync.projects WHERE workspace_id=$1 AND id=$2 FOR UPDATE",
      [row.workspace_id, row.project_id],
    );
    await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [
      row.github_installation_id,
    ]);
    await client.query(
      "SELECT id FROM codesync.repositories WHERE id=$1 FOR UPDATE",
      [row.id],
    );
    return new RepositoryStore(client).find(row.id);
  }
  private currentFor(row: RepositoryRow, current: RepositoryRow | undefined) {
    return (
      current &&
      !current.archived_at &&
      providerAllowed(current) &&
      current.projection_revision === row.projection_revision &&
      current.access_epoch === row.access_epoch
    );
  }
  private async sync(job: Job) {
    const row = await new RepositoryStore(this.pool).find(job.id);
    if (!row || row.sync_lease_token !== job.sync_lease_token) return;
    if (!providerAllowed(row) || row.archived_at) {
      await this.releaseImport(this.pool, job, null);
      return;
    }
    const provider = await this.repositories.canonical(row);
    if (!provider) {
      await transaction(this.pool, async (client) => {
        const current = await this.guard(client, row);
        if (
          !this.currentFor(row, current) ||
          current?.sync_lease_token !== job.sync_lease_token
        )
          return;
        await this.releaseImport(client, job, null, false, true);
      });
      return;
    }
    const stored = checkpoint.safeParse(row.sync_checkpoint);
    const prefix = providerPath(fullName(provider));
    const now = new Date(Date.now() - 90 * 86400_000).toISOString();
    let cursor: Checkpoint;
    if (stored.success) cursor = stored.data;
    else {
      let head: string | null = null;
      if (provider.default_branch) {
        const list = await this.github.get(
          row.github_installation_id,
          prefix + "/branches",
          branches,
          { per_page: "1" },
          row.github_repo_id,
        );
        if (list.value.length)
          head = (
            await this.github.get(
              row.github_installation_id,
              prefix +
                "/branches/" +
                encodeURIComponent(provider.default_branch),
              z.object({ commit: z.object({ sha }) }),
              {},
              row.github_repo_id,
            )
          ).value.commit.sha;
      }
      cursor = {
        stage: head ? "commits" : "pulls",
        page: 1,
        head,
        cutoff: now,
        truncated: false,
      };
    }
    let next: Awaited<ReturnType<GitHubWorker["importBatch"]>>;
    try {
      next = await this.importBatch(row, prefix, cursor);
    } catch (error) {
      if (
        cursor.stage !== "commits" ||
        !stored.success ||
        !(error instanceof GitHubFailure) ||
        error.status !== 404
      )
        throw error;
      await this.pool.query(
        `UPDATE codesync.repositories SET sync_checkpoint='{}', coverage_gap=true
        WHERE id=$1 AND sync_lease_token=$2 AND sync_lease_expires_at>statement_timestamp()`,
        [row.id, job.sync_lease_token],
      );
      await this.retryRepository(
        job,
        new Error("Pinned GitHub ref is unavailable"),
      );
      return;
    }
    await transaction(this.pool, async (client) => {
      const current = await this.guard(client, row);
      if (current?.sync_lease_token !== job.sync_lease_token) return;
      const owned = await client.query(
        `SELECT 1 FROM codesync.repositories WHERE id=$1
        AND sync_lease_token=$2 AND sync_lease_expires_at>statement_timestamp()`,
        [row.id, job.sync_lease_token],
      );
      if (!owned.rowCount) return;
      if (!this.currentFor(row, current)) {
        await this.releaseImport(
          client,
          job,
          stored.success ? stored.data : null,
        );
        return;
      }
      const store = new RepositoryStore(client);
      for (const commit of next.commits)
        await store.upsertCommit(row.id, commit);
      for (const pull of next.pulls) await store.upsertPull(row.id, pull);
      await store.observe(row, provider);
      await this.releaseImport(
        client,
        job,
        next.checkpoint,
        next.complete,
        false,
        next.truncated,
      );
    });
  }
  private async importBatch(
    row: RepositoryRow,
    prefix: string,
    cursor: Checkpoint,
  ) {
    const commitRows: z.infer<typeof commits> = [];
    const pulls: z.infer<typeof pull>[] = [];
    let complete = false;
    let next = { ...cursor };
    if (cursor.stage === "commits" && cursor.head) {
      const page = await this.github.get(
        row.github_installation_id,
        prefix + "/commits",
        commits,
        {
          per_page: "100",
          page: String(cursor.page),
          sha: cursor.head,
          since: cursor.cutoff,
        },
        row.github_repo_id,
      );
      commitRows.push(
        ...page.value.filter(
          (entry) => entry.commit.committer.date >= cursor.cutoff,
        ),
      );
      next =
        page.more && cursor.page < 5
          ? { ...next, page: cursor.page + 1 }
          : {
              ...next,
              page: 1,
              stage: "pulls",
              truncated: next.truncated || page.more,
            };
    } else {
      // Keep a page small enough to verify any closed PR whose list result omits merge state.
      const size = 10;
      const page = await this.github.get(
        row.github_installation_id,
        prefix + "/pulls",
        simplePulls,
        {
          per_page: String(size),
          page: String(cursor.page),
          state: cursor.stage === "open" ? "open" : "all",
          sort: "created",
          direction: "desc",
        },
        row.github_repo_id,
      );
      for (const record of page.value) {
        if (cursor.stage !== "open" && record.created_at < cursor.cutoff)
          continue;
        if (record.state === "closed" && record.merged_at === undefined) {
          const detail = (
            await this.github.get(
              row.github_installation_id,
              prefix + "/pulls/" + record.number,
              pull,
              {},
              row.github_repo_id,
            )
          ).value;
          pulls.push(detail);
        } else pulls.push({ ...record, merged_at: record.merged_at ?? null });
      }
      const more =
        page.more && (cursor.stage === "open" || pulls.length === size);
      if (more && cursor.page < 20) next.page++;
      else if (cursor.stage === "pulls")
        next = {
          ...next,
          page: 1,
          stage: "open",
          truncated: next.truncated || more,
        };
      else {
        complete = true;
        next.truncated ||= more;
      }
    }
    return {
      commits: commitRows,
      pulls,
      checkpoint: next,
      complete,
      truncated: next.truncated,
    };
  }
  private async releaseImport(
    db: Pool | PoolClient,
    job: Job,
    cursor: Checkpoint | null,
    complete = false,
    lost = false,
    truncated = false,
  ) {
    await db.query(
      `UPDATE codesync.repositories SET
      sync_status=CASE WHEN $4 THEN 'synced' ELSE 'pending' END,
      sync_checkpoint=COALESCE($3::jsonb,sync_checkpoint),
      sync_next_attempt_at=CASE WHEN $4 OR $5 THEN NULL ELSE statement_timestamp() END,
      sync_lease_token=NULL,sync_lease_expires_at=NULL,sync_failures=0,
      access_status=CASE WHEN $5 THEN 'hold' ELSE access_status END,
      synced_at=CASE WHEN $4 THEN statement_timestamp() ELSE synced_at END,
      last_provider_observed_at=CASE WHEN $4 THEN statement_timestamp() ELSE last_provider_observed_at END,
      coverage_gap=CASE WHEN $4 THEN $6 ELSE coverage_gap OR $5 END,
      projection_revision=projection_revision+1,updated_at=statement_timestamp()
      WHERE id=$1 AND sync_lease_token=$2 AND sync_lease_expires_at>statement_timestamp()`,
      [job.id, job.sync_lease_token, cursor, complete, lost, truncated],
    );
  }
  private async retryRepository(job: Job, error: unknown) {
    const terminal =
      job.sync_failures >= 4 || permanent(error) || unavailableAccess(error);
    await this.pool.query(
      `UPDATE codesync.repositories SET sync_status=$3,sync_next_attempt_at=$4,
      sync_lease_token=NULL,sync_lease_expires_at=NULL,sync_failures=sync_failures+1,
      last_sync_error_code=$5,updated_at=statement_timestamp()
      WHERE id=$1 AND sync_lease_token=$2 AND sync_lease_expires_at>statement_timestamp()`,
      [
        job.id,
        job.sync_lease_token,
        terminal ? "failed" : "pending",
        terminal ? null : retryAt(error, job.sync_failures),
        terminal ? "SYNC_FAILED" : "SYNC_RETRY",
      ],
    );
    if (terminal) this.audit("github_sync_failed", { repository_id: job.id });
  }
  private async delivery(event: Delivery) {
    const installId = event.github_installation_id;
    if (!installId) return this.finish(this.pool, event, "ignored");
    if (
      event.event === "installation" ||
      event.event === "installation_repositories"
    )
      return this.installationEvent(event, installId);
    const providerId = event.github_repo_id;
    if (!providerId) return this.finish(this.pool, event, "ignored");
    const row = await new RepositoryStore(this.pool).providerFind(
      installId,
      providerId,
    );
    if (!row) return this.finish(this.pool, event, "ignored");
    if (event.event === "repository") return this.repositoryEvent(event, row);
    if (row.archived_at) {
      await transaction(this.pool, async (client) => {
        const current = await this.guard(client, row);
        if (!current?.archived_at)
          throw new Error("Project archive state changed");
        if (!(await this.finish(client, event, "ignored"))) return;
        await client.query(
          `UPDATE codesync.repositories SET coverage_gap=true,
          projection_revision=projection_revision+1, updated_at=statement_timestamp() WHERE id=$1`,
          [row.id],
        );
      });
      return;
    }
    if (!providerAllowed(row)) return this.finish(this.pool, event, "ignored");
    if (event.event === "pull_request_review" && this.reviewImport) {
      const data = z
        .object({
          number: providerIdSchema,
          pr: providerIdSchema,
          review: providerIdSchema,
        })
        .parse(event.payload);
      const pr = await new RepositoryStore(this.pool).providerPull(
        row.id,
        data.number,
      );
      if (!pr || pr.github_pr_id !== data.pr)
        throw new Error("Review pull request mapping is unavailable");
      const provider = await this.repositories.canonical(row);
      if (!provider) throw new GitHubFailure(404);
      const revisionQuery =
        "SELECT synced_at::text AS stamp FROM codesync.review_events WHERE pull_request_id=$1 AND github_review_id=$2";
      const previous = (
        await this.pool.query<{ stamp: string }>(revisionQuery, [
          pr.id,
          data.review,
        ])
      ).rows[0]?.stamp;
      const result = (
        await this.github.get(
          installId,
          providerPath(fullName(provider)) +
            "/pulls/" +
            data.number +
            "/reviews/" +
            data.review,
          providerReview,
          {},
          providerId,
        )
      ).value;
      if (result.id !== data.review)
        throw new Error("Review identifier mismatch");
      if (result.state !== "PENDING" && (!result.user || !result.submitted_at))
        throw new Error("Submitted review evidence is incomplete");
      await transaction(this.pool, async (client) => {
        const current = await this.guard(client, row);
        if (!this.currentFor(row, current) || current?.archived_at)
          throw new Error("Review repository state changed");
        const revision = (
          await client.query<{ stamp: string }>(revisionQuery, [
            pr.id,
            data.review,
          ])
        ).rows[0]?.stamp;
        if (previous !== revision)
          throw new Error("Review changed during refresh");
        if (!(await this.finish(client, event, "processed"))) return;
        const store = new ReviewRepository(client);
        await store.upsert(pr.id, result, null, true);
        await new RepositoryStore(client).observe(row, provider);
      });
      return;
    }
    if (event.event === "push") {
      const change = z
        .object({ ref: z.string(), deleted: z.boolean(), forced: z.boolean() })
        .parse(event.payload);
      if (change.ref !== "refs/heads/" + row.default_branch)
        return this.finish(this.pool, event, "ignored");
      const provider = await this.repositories.canonical(row);
      if (!provider) throw new GitHubFailure(404);
      const defaultBranchChanged =
        provider.default_branch !== row.default_branch;
      let gap = change.deleted || change.forced || defaultBranchChanged;
      let facts: z.infer<typeof commits> = [];
      if (!gap && provider.default_branch) {
        const prefix = providerPath(fullName(provider));
        const head = (
          await this.github.get(
            installId,
            prefix + "/branches/" + encodeURIComponent(provider.default_branch),
            z.object({ commit: z.object({ sha }) }),
            {},
            providerId,
          )
        ).value.commit.sha;
        const page = await this.github.get(
          installId,
          prefix + "/commits",
          commits,
          { per_page: "100", sha: head },
          providerId,
        );
        facts = page.value;
        gap = page.more;
      }
      await transaction(this.pool, async (client) => {
        const current = await this.guard(client, row);
        if (!this.currentFor(row, current))
          throw new Error("Repository changed during GitHub read");
        if (!(await this.finish(client, event, "processed"))) return;
        const store = new RepositoryStore(client);
        if (gap && facts.length) {
          const overlap = await client.query(
            `SELECT 1 FROM codesync.commits
            WHERE repository_id=$1 AND sha=ANY($2::text[]) LIMIT 1`,
            [row.id, facts.map((fact) => fact.sha)],
          );
          if (overlap.rowCount) gap = false;
        }
        for (const commit of facts) await store.upsertCommit(row.id, commit);
        await store.observe(row, provider);
        if (
          change.deleted ||
          change.forced ||
          defaultBranchChanged ||
          (gap && current?.sync_status === "synced")
        ) {
          await this.schedule(client, row.id);
        } else {
          await client.query(
            `UPDATE codesync.repositories SET projection_revision=projection_revision+1,
            last_provider_observed_at=statement_timestamp(), coverage_gap=coverage_gap OR $2 WHERE id=$1`,
            [row.id, gap],
          );
        }
      });
      return;
    }
    if (event.event !== "pull_request")
      return this.finish(this.pool, event, "ignored");
    const { number } = z
      .object({ number: providerIdSchema })
      .parse(event.payload);
    const provider = await this.repositories.canonical(row);
    if (!provider) throw new GitHubFailure(404);
    const currentPull = (
      await this.github.get(
        installId,
        providerPath(fullName(provider)) + "/pulls/" + number,
        pull,
        {},
        providerId,
      )
    ).value;
    if (currentPull.number !== number)
      throw new Error("Unexpected GitHub PR number");
    await transaction(this.pool, async (client) => {
      const current = await this.guard(client, row);
      if (!this.currentFor(row, current))
        throw new Error("Repository changed during GitHub read");
      if (!(await this.finish(client, event, "processed"))) return;
      const store = new RepositoryStore(client);
      await store.upsertPull(row.id, currentPull);
      await store.observe(row, provider);
      await client.query(
        `UPDATE codesync.repositories SET projection_revision=projection_revision+1,
        last_provider_observed_at=statement_timestamp() WHERE id=$1`,
        [row.id],
      );
    });
  }
  private async installationEvent(event: Delivery, install: string) {
    const bound = (
      await this.pool.query<{
        id: string;
        workspace_id: string;
        access_epoch: string;
        account_github_id: string;
      }>(
        `
      SELECT id,workspace_id,access_epoch,account_github_id FROM codesync.github_installations WHERE github_installation_id=$1`,
        [install],
      )
    ).rows[0];
    if (!bound) return this.finish(this.pool, event, "ignored");
    this.github.invalidate(install);
    const current = await this.github.appInstallation(install);
    const allowed = current?.account.id === bound.account_github_id;
    const chosen: string[] = [];
    if (allowed) {
      for (let page = 1; page <= 20; page++) {
        const listing = await this.github.repositories(install, page, 100);
        chosen.push(...listing.value.repositories.map((value) => value.id));
        if (!listing.more) break;
        if (page === 20)
          throw new Error("GitHub selection verification exceeds limit");
        await this.heartbeat(event);
      }
    }
    await transaction(this.pool, async (client) => {
      await client.query(
        "SET LOCAL lock_timeout='1s'; SET LOCAL statement_timeout='3s'",
      );
      await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [install]);
      const seen = (
        await client.query<{ access_epoch: string }>(
          "SELECT access_epoch FROM codesync.github_installations WHERE id=$1",
          [bound.id],
        )
      ).rows[0];
      if (seen?.access_epoch !== bound.access_epoch)
        throw new Error("Installation changed during GitHub read");
      const saved = installationCheckpoint.safeParse(event.work_checkpoint);
      const after =
        saved.success && saved.data.epoch === bound.access_epoch
          ? saved.data.after
          : null;
      const target = (
        await client.query<{ id: string }>(
          `SELECT id FROM codesync.repositories
        WHERE workspace_id=$1 AND installation_id=$2 AND ($3::uuid IS NULL OR id>$3)
        ORDER BY id LIMIT $4 FOR UPDATE`,
          [bound.workspace_id, bound.id, after, lifecycleBatch + 1],
        )
      ).rows;
      const batch = target.slice(0, lifecycleBatch);
      const remaining = target.length > batch.length;
      const nextEpoch = after
        ? bound.access_epoch
        : String(BigInt(bound.access_epoch) + 1n);
      if (remaining) {
        const checkpoint = {
          version: 1,
          after: batch.at(-1)?.id,
          epoch: nextEpoch,
        };
        const yielded = await client.query(
          `UPDATE codesync.webhook_deliveries SET status='pending',
          work_checkpoint=$3, next_attempt_at=statement_timestamp(), lease_token=NULL, lease_expires_at=NULL,
          updated_at=statement_timestamp() WHERE delivery_id=$1 AND lease_token=$2 AND lease_expires_at>statement_timestamp()`,
          [event.delivery_id, event.lease_token, checkpoint],
        );
        if (!yielded.rowCount) return;
      } else if (!(await this.finish(client, event, "processed"))) return;
      await client.query(
        `UPDATE codesync.github_installations SET access_status=$2,
        access_epoch=$3,updated_at=statement_timestamp(),
        last_verified_at=statement_timestamp() WHERE id=$1`,
        [bound.id, allowed ? "allowed" : "revoked", nextEpoch],
      );
      await client.query(
        `UPDATE codesync.repositories SET
        access_status=CASE WHEN github_repo_id=ANY($2::bigint[]) THEN 'allowed' ELSE 'revoked' END,
        projection_revision=projection_revision+1,sync_lease_token=NULL,sync_lease_expires_at=NULL,
        sync_status=CASE WHEN github_repo_id=ANY($2::bigint[]) AND (access_status<>'allowed' OR sync_status='syncing') THEN 'pending'
          WHEN sync_status='syncing' THEN 'pending' ELSE sync_status END,
        sync_next_attempt_at=CASE WHEN NOT github_repo_id=ANY($2::bigint[]) THEN NULL
          WHEN access_status<>'allowed' OR sync_status IN ('syncing','pending') THEN statement_timestamp()
          ELSE sync_next_attempt_at END,
        coverage_gap=coverage_gap OR access_status<>'allowed' OR NOT github_repo_id=ANY($2::bigint[]),
        last_verified_at=statement_timestamp(),updated_at=statement_timestamp()
        WHERE id=ANY($1::uuid[])`,
        [batch.map(({ id }) => id), chosen],
      );
    });
  }
  private async repositoryEvent(event: Delivery, row: RepositoryRow) {
    this.github.invalidate(row.github_installation_id);
    const provider = await this.repositories.canonical(row);
    await transaction(this.pool, async (client) => {
      const current = await this.guard(client, row);
      if (
        !current ||
        current.access_epoch !== row.access_epoch ||
        current.projection_revision !== row.projection_revision
      )
        throw new Error("Repository changed during GitHub read");
      if (!(await this.finish(client, event, "processed"))) return;
      if (provider) {
        await new RepositoryStore(client).observe(row, provider);
        if (current.access_status !== "allowed") {
          await client.query(
            "UPDATE codesync.repositories SET access_status='allowed' WHERE id=$1",
            [row.id],
          );
          await this.schedule(client, row.id);
        }
      } else {
        await client.query(
          `UPDATE codesync.repositories SET access_status='revoked',coverage_gap=true,
          projection_revision=projection_revision+1,sync_lease_token=NULL,sync_lease_expires_at=NULL,
          sync_status=CASE WHEN sync_status='syncing' THEN 'pending' ELSE sync_status END,
          sync_next_attempt_at=NULL,updated_at=statement_timestamp() WHERE id=$1`,
          [row.id],
        );
      }
    });
  }
  private async schedule(client: PoolClient, id: string) {
    await client.query(
      `UPDATE codesync.repositories SET sync_status='pending',sync_checkpoint='{}',
      sync_next_attempt_at=statement_timestamp(),sync_lease_token=NULL,sync_lease_expires_at=NULL,
      coverage_gap=true,projection_revision=projection_revision+1,sync_failures=0 WHERE id=$1`,
      [id],
    );
  }
  private async heartbeat(event: Delivery) {
    const heartbeat = await this.pool.query(
      `UPDATE codesync.webhook_deliveries
      SET lease_expires_at=statement_timestamp()+interval '60 seconds'
      WHERE delivery_id=$1 AND lease_token=$2 AND lease_expires_at>statement_timestamp()
        AND received_at>statement_timestamp()-interval '24 hours'`,
      [event.delivery_id, event.lease_token],
    );
    if (!heartbeat.rowCount) throw new Error("GitHub delivery lease expired");
  }
  private async finish(
    db: Pool | PoolClient,
    event: Delivery,
    status: "processed" | "ignored",
  ) {
    return (
      (
        await db.query(
          `UPDATE codesync.webhook_deliveries SET status=$3,
      completed_at=statement_timestamp(),next_attempt_at=NULL,lease_token=NULL,lease_expires_at=NULL,
      access_gate_pending=false,updated_at=statement_timestamp()
      WHERE delivery_id=$1 AND lease_token=$2 AND lease_expires_at>statement_timestamp()`,
          [event.delivery_id, event.lease_token, status],
        )
      ).rowCount === 1
    );
  }
  private async retryDelivery(event: Delivery, error: unknown) {
    const when = retryAt(error, event.failure_count);
    const terminal =
      event.failure_count >= 4 ||
      permanent(error) ||
      when.getTime() - event.received_at.getTime() >= 86_400_000;
    await this.pool.query(
      `UPDATE codesync.webhook_deliveries SET status=$3,
      completed_at=CASE WHEN $3='failed' THEN statement_timestamp() ELSE NULL END,
      next_attempt_at=$4,lease_token=NULL,lease_expires_at=NULL,failure_count=failure_count+1,last_error_code=$5,
      updated_at=statement_timestamp()
      WHERE delivery_id=$1 AND lease_token=$2 AND lease_expires_at>statement_timestamp()`,
      [
        event.delivery_id,
        event.lease_token,
        terminal ? "failed" : "retry_scheduled",
        terminal ? null : when,
        terminal ? "DELIVERY_FAILED" : "DELIVERY_RETRY",
      ],
    );
    if (terminal)
      this.audit("github_delivery_failed", { delivery_id: event.delivery_id });
  }
  async cleanup() {
    await this.pool
      .query(`UPDATE codesync.webhook_deliveries SET payload=NULL WHERE delivery_id IN (
      SELECT delivery_id FROM codesync.webhook_deliveries WHERE payload IS NOT NULL AND NOT access_gate_pending
        AND completed_at < statement_timestamp()-interval '30 days' ORDER BY completed_at LIMIT 500
    )`);
  }
}

const providerIdSchema = providerId;
