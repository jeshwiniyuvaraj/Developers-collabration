import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { transaction } from "../../database/pool.ts";
import { GitHubFailure } from "../../integrations/github/github.client.ts";
import type { GitHubClient } from "../../integrations/github/github.client.ts";
import type { Audit } from "../../middleware/request.ts";
import type { Repositories } from "../repositories/repositories.service.ts";
import {
  fullName,
  providerAllowed,
  providerPath,
  RepositoryStore,
} from "../repositories/repositories.store.ts";
import { ReviewRepository } from "./reviews.repository.ts";
import {
  providerComment,
  providerReview,
  submittedState,
} from "./reviews.schema.ts";
import type { ProviderReview } from "./reviews.schema.ts";

type Recovery = {
  id: string;
  pull_request_id: string;
  actor_id: string;
  github_actor_id: string;
  operation: "comment" | "review";
  evidence_id: string;
  evidence_at: Date;
  evidence_state: string | null;
  expected_head_sha: string | null;
  reconciliation_attempts: number;
  reconciliation_fence: string;
};
export class ReviewReconciliation {
  private readonly db: Pool;
  private readonly github: GitHubClient;
  private readonly repositories: Repositories;
  private readonly audit: Audit;
  constructor(
    db: Pool,
    github: GitHubClient,
    repositories: Repositories,
    audit: Audit,
  ) {
    this.db = db;
    this.github = github;
    this.repositories = repositories;
    this.audit = audit;
  }

  async tick() {
    const task = (
      await this.db.query<Recovery>(
        `WITH due AS (
        SELECT s.id FROM codesync.review_submissions s JOIN codesync.pull_requests p ON p.id=s.pull_request_id
        JOIN codesync.repositories r ON r.id=p.repository_id
        JOIN codesync.github_installations i ON i.id=r.installation_id AND i.workspace_id=r.workspace_id
        WHERE s.status='outcome_unknown' AND s.evidence_id IS NOT NULL AND s.reconciliation_attempts<5
          AND s.reconcile_at<=statement_timestamp() AND r.access_status='allowed' AND i.access_status='allowed'
          AND NOT EXISTS (SELECT 1 FROM codesync.webhook_deliveries w WHERE w.access_gate_pending
            AND w.github_installation_id=i.github_installation_id AND (w.github_repo_id IS NULL OR w.github_repo_id=r.github_repo_id))
        ORDER BY s.reconcile_at,s.id LIMIT 1 FOR UPDATE OF s SKIP LOCKED
      )
      UPDATE codesync.review_submissions s SET reconciliation_fence=$1,
        reconcile_at=statement_timestamp()+interval '45 seconds',reconciliation_attempts=reconciliation_attempts+1
      FROM due WHERE s.id=due.id RETURNING s.*`,
        [randomUUID()],
      )
    ).rows[0];
    if (!task) return;
    try {
      await this.apply(task);
    } catch (error) {
      const rate = error instanceof GitHubFailure ? (error.retryAt ?? 0) : 0;
      await this.db.query(
        `UPDATE codesync.review_submissions SET reconciliation_fence=NULL,reconcile_at=$3
        WHERE id=$1 AND reconciliation_fence=$2`,
        [
          task.id,
          task.reconciliation_fence,
          new Date(
            Math.max(rate, Date.now() + 30_000 * task.reconciliation_attempts),
          ),
        ],
      );
      if (task.reconciliation_attempts === 5)
        this.audit("review_reconciliation_exhausted", {
          submission_id: task.id,
          pull_request_id: task.pull_request_id,
        });
    }
  }

  private async apply(task: Recovery) {
    const store = new RepositoryStore(this.db);
    const pull = await store.pull(task.pull_request_id);
    const repo = pull && (await store.find(pull.repository_id));
    if (!pull || !repo || !providerAllowed(repo))
      throw new Error("Review recovery scope unavailable");
    const provider = await this.repositories.canonical(repo);
    if (!provider) throw new GitHubFailure(404);
    const path = providerPath(fullName(provider));
    let review: ProviderReview | undefined;
    if (task.operation === "review") {
      const result = (
        await this.github.get(
          repo.github_installation_id,
          path + "/pulls/" + pull.number + "/reviews/" + task.evidence_id,
          providerReview,
          {},
          repo.github_repo_id,
        )
      ).value;
      if (
        result.id !== task.evidence_id ||
        result.user?.id !== task.github_actor_id ||
        result.commit_id !== task.expected_head_sha ||
        !result.submitted_at ||
        Date.parse(result.submitted_at) !== task.evidence_at.getTime() ||
        (result.state !== task.evidence_state && result.state !== "DISMISSED")
      )
        throw new Error("Review evidence mismatch");
      review = result;
    } else {
      const result = (
        await this.github.get(
          repo.github_installation_id,
          path + "/issues/comments/" + task.evidence_id,
          providerComment,
          {},
          repo.github_repo_id,
        )
      ).value;
      if (
        result.id !== task.evidence_id ||
        result.user.id !== task.github_actor_id ||
        Date.parse(result.created_at) !== task.evidence_at.getTime() ||
        result.issue_url.toLowerCase() !==
          (
            "https://api.github.com" +
            path +
            "/issues/" +
            pull.number
          ).toLowerCase()
      )
        throw new Error("Comment evidence mismatch");
    }
    await transaction(this.db, async (client) => {
      await client.query(
        "SET LOCAL lock_timeout='1s'; SET LOCAL statement_timeout='3s'",
      );
      await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [
        repo.github_installation_id,
      ]);
      const current = await new RepositoryStore(client).find(repo.id);
      if (
        !current ||
        !providerAllowed(current) ||
        current.access_epoch !== repo.access_epoch
      )
        throw new Error("Review recovery scope changed");
      const locked = await client.query(
        "SELECT 1 FROM codesync.review_submissions WHERE id=$1 AND reconciliation_fence=$2 AND status='outcome_unknown' FOR UPDATE",
        [task.id, task.reconciliation_fence],
      );
      if (!locked.rowCount) return;
      if (review) {
        const writer = new ReviewRepository(client);
        await writer.upsert(
          pull.id,
          { ...review, state: submittedState.parse(task.evidence_state) },
          task.actor_id,
          false,
        );
        if (review.state === "DISMISSED") {
          // Dismissal observed by the targeted read cannot restore a superseded decision.
          await client.query(
            `UPDATE codesync.review_events SET state='DISMISSED',synced_at=statement_timestamp()
            WHERE pull_request_id=$1 AND github_review_id=$2 AND state<>'DISMISSED'`,
            [pull.id, review.id],
          );
        }
      }
      await client.query(
        `UPDATE codesync.review_submissions SET status='confirmed',
        provider_id=evidence_id,provider_submitted_at=evidence_at,result_state=evidence_state,
        provider_review_id=CASE WHEN operation='review' THEN evidence_id END,
        result_commit_sha=expected_head_sha,revision_observation=CASE WHEN operation='review' THEN 'unverified' END,
        evidence_id=NULL,evidence_at=NULL,evidence_state=NULL,reconcile_at=NULL,reconciliation_fence=NULL,updated_at=statement_timestamp()
        WHERE id=$1 AND reconciliation_fence=$2`,
        [task.id, task.reconciliation_fence],
      );
    });
  }
}
