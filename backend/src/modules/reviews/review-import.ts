import type { Pool } from "pg";
import { z } from "zod";
import { transaction } from "../../database/pool.ts";
import { GitHubFailure } from "../../integrations/github/github.client.ts";
import type { GitHubClient } from "../../integrations/github/github.client.ts";
import { pull } from "../../integrations/github/github.schema.ts";
import type { Audit } from "../../middleware/request.ts";
import type { Repositories } from "../repositories/repositories.service.ts";
import {
  fullName,
  providerAllowed,
  providerPath,
  RepositoryStore,
} from "../repositories/repositories.store.ts";
import { ReviewRepository } from "./reviews.repository.ts";
import { providerReview } from "./reviews.schema.ts";
import type { ProviderReview } from "./reviews.schema.ts";

type Import = {
  pull_request_id: string;
  head_sha: string;
  base_sha: string;
  attempt_count: number;
  fence: string;
};
export class ReviewImport {
  private readonly pool: Pool;
  private readonly github: GitHubClient;
  private readonly repositories: Repositories;
  private readonly audit: Audit;
  constructor(
    pool: Pool,
    github: GitHubClient,
    repositories: Repositories,
    audit: Audit,
  ) {
    this.pool = pool;
    this.github = github;
    this.repositories = repositories;
    this.audit = audit;
  }

  private async claim() {
    return (
      await this.pool.query<Import>(`WITH target AS (
        SELECT p.id,p.head_sha,p.base_sha FROM codesync.pull_requests p
        JOIN codesync.repositories r ON r.id=p.repository_id
        JOIN codesync.projects project ON project.id=r.project_id AND project.workspace_id=r.workspace_id
        JOIN codesync.github_installations i ON i.id=r.installation_id AND i.workspace_id=r.workspace_id
        LEFT JOIN codesync.review_coverage c ON c.pull_request_id=p.id
        WHERE project.archived_at IS NULL AND r.access_status='allowed' AND i.access_status='allowed'
          AND NOT EXISTS (SELECT 1 FROM codesync.webhook_deliveries w WHERE w.access_gate_pending
            AND w.github_installation_id=i.github_installation_id AND (w.github_repo_id IS NULL OR w.github_repo_id=r.github_repo_id))
          AND (c.pull_request_id IS NULL OR c.head_sha<>p.head_sha OR c.base_sha<>p.base_sha
            OR (c.attempt_count<5 AND c.next_attempt_at<=statement_timestamp()))
        ORDER BY p.provider_updated_at DESC,p.id LIMIT 1 FOR UPDATE OF p SKIP LOCKED
      )
      INSERT INTO codesync.review_coverage(pull_request_id,head_sha,base_sha,complete,attempt_count,next_attempt_at)
        SELECT id,head_sha,base_sha,false,1,statement_timestamp()+interval '2 minutes' FROM target
      ON CONFLICT (pull_request_id) DO UPDATE SET head_sha=EXCLUDED.head_sha,base_sha=EXCLUDED.base_sha,
        complete=false,observed_at=statement_timestamp(),next_attempt_at=EXCLUDED.next_attempt_at,
        attempt_count=CASE WHEN (review_coverage.head_sha,review_coverage.base_sha)=(EXCLUDED.head_sha,EXCLUDED.base_sha)
          THEN review_coverage.attempt_count+1 ELSE 1 END
      RETURNING pull_request_id,head_sha,base_sha,attempt_count,observed_at::text AS fence`)
    ).rows[0];
  }

  async tick() {
    await new ReviewRepository(this.pool).expire();
    const task = await this.claim();
    if (!task) return;
    try {
      await this.readAndApply(task);
    } catch (error) {
      const retry = error instanceof GitHubFailure ? (error.retryAt ?? 0) : 0;
      await this.pool.query(
        `UPDATE codesync.review_coverage SET next_attempt_at=$3
        WHERE pull_request_id=$1 AND observed_at=$2::timestamptz`,
        [
          task.pull_request_id,
          task.fence,
          new Date(Math.max(retry, Date.now() + 30_000 * task.attempt_count)),
        ],
      );
      if (task.attempt_count === 5)
        this.audit("review_import_unavailable", {
          pull_request_id: task.pull_request_id,
        });
    }
  }

  private async readAndApply(task: Import) {
    const store = new RepositoryStore(this.pool);
    const local = await store.pull(task.pull_request_id);
    const row = local && (await store.find(local.repository_id));
    if (!local || !row || row.archived_at || !providerAllowed(row))
      throw new Error("Review source unavailable");
    const provider = await this.repositories.canonical(row);
    if (!provider) throw new GitHubFailure(404);
    const path = providerPath(fullName(provider)) + "/pulls/" + local.number;
    const get = <T>(
      address: string,
      schema: z.ZodType<T>,
      query: Record<string, string> = {},
    ) =>
      this.github.get(
        row.github_installation_id,
        address,
        schema,
        query,
        row.github_repo_id,
      );
    const matches = (value: z.infer<typeof pull>) =>
      value.id === local.github_pr_id &&
      value.number === local.number &&
      value.head.sha === task.head_sha &&
      value.base.sha === task.base_sha;
    if (!matches((await get(path, pull)).value))
      throw new Error("Comparison changed");
    const records: ProviderReview[] = [];
    let complete = false;
    for (let page = 1; page <= 4; page++) {
      const result = await get(
        path + "/reviews",
        z.array(providerReview).max(100),
        { page: String(page), per_page: "100" },
      );
      records.push(...result.value);
      if (!result.more) {
        complete = records.every(
          (review) =>
            review.state === "PENDING" ||
            Boolean(
              review.user &&
              review.submitted_at &&
              (review.state === "COMMENTED" || review.commit_id),
            ),
        );
        break;
      }
    }
    if (!matches((await get(path, pull)).value))
      throw new Error("Comparison changed");
    await transaction(this.pool, async (client) => {
      await client.query(
        "SET LOCAL lock_timeout='1s'; SET LOCAL statement_timeout='3s'",
      );
      await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [
        row.github_installation_id,
      ]);
      const working = new RepositoryStore(client);
      const current = await working.find(row.id);
      const latest = await working.pull(local.id);
      if (
        !current ||
        !providerAllowed(current) ||
        current.archived_at ||
        current.access_epoch !== row.access_epoch ||
        latest?.head_sha !== task.head_sha ||
        latest.base_sha !== task.base_sha
      )
        throw new Error("Review source changed");
      const fence = await client.query(
        `UPDATE codesync.review_coverage SET complete=$3,next_attempt_at=NULL,observed_at=statement_timestamp()
        WHERE pull_request_id=$1 AND observed_at=$2::timestamptz`,
        [local.id, task.fence, complete],
      );
      if (!fence.rowCount) return;
      const writer = new ReviewRepository(client);
      for (const review of records)
        await writer.upsert(local.id, review, null, false);
      await working.observe(row, provider);
    });
  }
}
