import { createHmac, timingSafeEqual } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { GitHubFailure } from "../../integrations/github/github.client.ts";
import { pull, repository } from "../../integrations/github/github.schema.ts";
import { HttpError, unavailable } from "../../middleware/errors.ts";
import type { Audit } from "../../middleware/request.ts";
import { reauthorize } from "../auth/github-identity.ts";
import type { GitHubIdentity } from "../auth/github-identity.ts";
import { missingRepository } from "../repositories/repositories.scope.ts";
import type { RepositoryActor } from "../repositories/repositories.scope.ts";
import { RepositoryStore } from "../repositories/repositories.store.ts";
import { ReviewRepository } from "./reviews.repository.ts";
import type { Receipt } from "./reviews.repository.ts";
import { providerComment, providerReview } from "./reviews.schema.ts";
import type { Intent, ProviderReview } from "./reviews.schema.ts";
import {
  actionDenied,
  closed,
  publicReceipt,
  stale,
} from "./reviews.service.ts";
import type { Reviews } from "./reviews.service.ts";

const responseState = {
  COMMENT: "COMMENTED",
  APPROVE: "APPROVED",
  REQUEST_CHANGES: "CHANGES_REQUESTED",
} as const;
const inProgress = () =>
  new HttpError(
    409,
    "REVIEW_SUBMISSION_IN_PROGRESS",
    "A submission for this pull request is still being processed.",
  );
const denied = () =>
  new HttpError(
    403,
    "GITHUB_ACTION_DENIED",
    "GitHub did not allow this action.",
  );
const rejected = () =>
  new HttpError(
    422,
    "GITHUB_ACTION_REJECTED",
    "GitHub rejected this submission.",
  );
type Evidence = {
  id: string;
  at: string;
  state?: string;
  commit?: string;
  revision?: string;
};
type Scope = Awaited<ReturnType<Reviews["resolve"]>>;

export function receiptOutcome(row: Receipt, created: boolean) {
  if (row.status === "rejected") {
    if (row.failure_code === "GITHUB_REAUTHORIZATION_REQUIRED")
      throw reauthorize();
    if (row.failure_code === "GITHUB_ACTION_REJECTED") throw rejected();
    if (row.failure_code === "GITHUB_RATE_LIMITED") {
      const seconds = Math.max(
        1,
        Math.ceil(
          ((row.retry_at?.getTime() ?? Date.now()) - Date.now()) / 1000,
        ),
      );
      throw new GitHubFailure(429, Date.now() + seconds * 1000);
    }
    throw denied();
  }
  return {
    status: row.status === "confirmed" ? (created ? 201 : 200) : 202,
    item: publicReceipt(row),
  };
}

export class ReviewSubmissions {
  private readonly key: Buffer;
  private readonly pool: Pool;
  private readonly reviews: Reviews;
  private readonly identity: GitHubIdentity;
  private readonly audit: Audit;
  constructor(
    pool: Pool,
    reviews: Reviews,
    identity: GitHubIdentity,
    audit: Audit,
    secret: string,
  ) {
    this.pool = pool;
    this.reviews = reviews;
    this.identity = identity;
    this.audit = audit;
    this.key = createHmac("sha256", Buffer.from(secret, "base64url"))
      .update("review-intent-v1")
      .digest();
  }

  private fingerprint(intent: Intent, providerActor: string) {
    const fields =
      intent.operation === "review"
        ? [
            intent.event,
            intent.body ?? null,
            intent.expected_head_sha,
            intent.expected_base_sha,
          ]
        : [intent.body];
    return createHmac("sha256", this.key)
      .update(JSON.stringify([1, intent.operation, providerActor, fields]))
      .digest();
  }

  private replay(row: Receipt, intent: Intent) {
    if (
      !timingSafeEqual(
        row.fingerprint,
        this.fingerprint(intent, row.github_actor_id),
      )
    )
      throw new HttpError(
        409,
        "IDEMPOTENCY_CONFLICT",
        "This submission key belongs to different input.",
      );
    return receiptOutcome(row, false);
  }

  private async permission(
    client: PoolClient,
    scope: Scope,
    user: string,
    actor: string,
    intent: Intent,
  ) {
    if (intent.operation === "comment") return;
    const { pull, repo } = scope;
    if (!pull.author_github_id || pull.author_github_id === actor)
      throw actionDenied();
    const eligible = await client.query(
      `SELECT 1 FROM codesync.review_assignments a
      JOIN codesync.project_members m ON m.project_id=$3 AND m.user_id=a.reviewer_id
      WHERE a.pull_request_id=$1 AND a.reviewer_id=$2`,
      [pull.id, user, repo.project_id],
    );
    if (!eligible.rowCount) throw actionDenied();
  }

  private async preflight(
    scope: Scope,
    intent: Intent,
    token: string,
    actor: string,
  ) {
    const github = this.reviews.github;
    if (!github) throw unavailable();
    const path = await this.reviews.live(scope);
    const target = path + "/pulls/" + scope.pull.number;
    try {
      if ((await github.reviewActor(token)) !== actor) throw reauthorize();
      if (
        !(await github.reviewRepositoryAccess(
          token,
          scope.repo.github_installation_id,
          scope.repo.github_repo_id,
        ))
      )
        throw denied();
      const repo = await github.reviewUserRead(token, path, repository);
      if (repo.id !== scope.repo.github_repo_id) throw denied();
      const current = await github.reviewUserRead(token, target, pull);
      if (
        current.id !== scope.pull.github_pr_id ||
        current.number !== scope.pull.number
      )
        throw denied();
      if (current.state !== "open" || current.merged_at) throw closed();
      if (intent.operation === "review") {
        if (
          !current.user ||
          current.user.id !== scope.pull.author_github_id ||
          current.user.id === actor
        )
          throw actionDenied();
        if (
          current.head.sha !== intent.expected_head_sha ||
          current.base.sha !== intent.expected_base_sha
        )
          throw stale();
      }
    } catch (error) {
      if (error instanceof GitHubFailure && !error.retryAt) {
        if (error.status === 401) throw reauthorize();
        if ([403, 404].includes(error.status)) throw denied();
      }
      throw error;
    }
    return { path, target, observedAt: Date.now() };
  }

  async submit(
    actor: RepositoryActor,
    id: string,
    key: string,
    intent: Intent,
  ) {
    const user = actor.principal.userId;
    // Validate a replay against current visibility, independently of new write permission.
    const local = await this.reviews.scopes.transaction(async (client) => {
      const scope = await this.reviews.resolve(client, actor, id);
      const prior = await new ReviewRepository(client).byKey(id, user, key);
      return { scope, prior };
    });
    if (local.prior) {
      await this.reviews.receipt(actor, local.prior.id);
      const current = await new ReviewRepository(this.pool).byKey(
        id,
        user,
        key,
      );
      if (!current) throw missingRepository();
      return this.replay(current, intent);
    }
    if (local.scope.pull.state !== "open") throw closed();
    const capability = await this.identity.capability(user);
    await this.reviews.scopes.transaction((client) =>
      this.permission(client, local.scope, user, capability.actor, intent),
    );
    const preflight = await this.preflight(
      local.scope,
      intent,
      capability.token,
      capability.actor,
    ).catch(async (error: unknown) => {
      if (
        error instanceof HttpError &&
        error.code === "GITHUB_REAUTHORIZATION_REQUIRED"
      )
        await this.identity.invalidate(user, capability.generation);
      throw error;
    });
    const admitted = await this.reviews.scopes.transaction(async (client) => {
      const store = new ReviewRepository(client);
      const scope = await this.reviews.resolve(client, actor, id, "write");
      this.reviews.compareAccess(local.scope, scope);
      await store.expire(id, user);
      const prior = await store.byKey(id, user, key);
      if (prior) return { prior };
      const current = await client.query(
        `SELECT 1 FROM codesync.github_user_links WHERE user_id=$1 AND generation=$2
        AND expires_at>statement_timestamp() FOR SHARE`,
        [user, capability.generation],
      );
      if (!current.rowCount) throw reauthorize();
      await this.permission(client, scope, user, capability.actor, intent);
      if (Date.now() - preflight.observedAt > 10_000)
        throw unavailable("GitHub verification expired. Try again.");
      const unknown = await client.query(
        `SELECT 1 FROM codesync.review_submissions
        WHERE pull_request_id=$1 AND actor_id=$2 AND operation=$3 AND status='outcome_unknown' LIMIT 1`,
        [id, user, intent.operation],
      );
      if (unknown.rowCount)
        throw new HttpError(
          409,
          "REVIEW_OUTCOME_UNRESOLVED",
          "An earlier submission of this kind may have reached GitHub. Check its status before submitting again.",
        );
      const claimed = await store.claim(
        id,
        user,
        key,
        capability.actor,
        this.fingerprint(intent, capability.actor),
        intent,
      );
      if (!claimed) throw inProgress();
      return { claimed };
    });
    if (admitted.prior) return this.replay(admitted.prior, intent);
    const receipt = admitted.claimed;
    const result = await this.dispatch(
      local.scope,
      receipt,
      capability.token,
      preflight,
      intent,
    );
    if (result.failure_code === "GITHUB_REAUTHORIZATION_REQUIRED")
      await this.identity.invalidate(user, capability.generation);
    await this.reviews.receipt(actor, receipt.id);
    return receiptOutcome(result, true);
  }

  private async dispatch(
    scope: Scope,
    receipt: Receipt,
    token: string,
    preflight: Awaited<ReturnType<ReviewSubmissions["preflight"]>>,
    intent: Intent,
  ) {
    const github = this.reviews.github;
    if (!github) throw unavailable();
    let review: ProviderReview | undefined;
    let observedComparison:
      Awaited<ReturnType<Reviews["comparison"]>> | undefined;
    let evidence: Evidence | undefined;
    let failure: string | undefined;
    let retryAt: Date | undefined;
    try {
      if (intent.operation === "review") {
        const candidate = await github.reviewUserWrite(
          token,
          preflight.target + "/reviews",
          providerReview,
          {
            event: intent.event,
            body: intent.body,
            commit_id: intent.expected_head_sha,
          },
        );
        if (
          candidate.user?.id === receipt.github_actor_id &&
          candidate.commit_id === intent.expected_head_sha &&
          candidate.state === responseState[intent.event] &&
          candidate.submitted_at
        ) {
          review = candidate;
          const current = await this.reviews
            .comparison(scope, preflight.path)
            .catch(() => undefined);
          observedComparison = current;
          const revision = current
            ? current.head.sha === intent.expected_head_sha &&
              current.base.sha === intent.expected_base_sha
              ? "current"
              : "moved"
            : "unverified";
          evidence = {
            id: candidate.id,
            at: candidate.submitted_at,
            state: candidate.state,
            commit: candidate.commit_id,
            revision,
          };
        }
      } else {
        const path = preflight.path + "/issues/" + scope.pull.number;
        const comment = await github.reviewUserWrite(
          token,
          path + "/comments",
          providerComment,
          { body: intent.body },
        );
        if (
          comment.user.id === receipt.github_actor_id &&
          comment.issue_url.toLowerCase() ===
            ("https://api.github.com" + path).toLowerCase()
        )
          evidence = { id: comment.id, at: comment.created_at };
      }
    } catch (error) {
      if (error instanceof GitHubFailure) {
        if (error.retryAt) {
          failure = "GITHUB_RATE_LIMITED";
          retryAt = new Date(error.retryAt);
        } else if (error.status === 401)
          failure = "GITHUB_REAUTHORIZATION_REQUIRED";
        else if ([403, 404].includes(error.status))
          failure = "GITHUB_ACTION_DENIED";
        else if ([400, 422].includes(error.status))
          failure = "GITHUB_ACTION_REJECTED";
      }
    }
    if (!evidence && !failure)
      this.audit("review_submission_unknown", {
        submission_id: receipt.id,
        pull_request_id: scope.pull.id,
      });
    const store = new ReviewRepository(this.pool);
    if (!evidence)
      return (
        (await store.complete(
          receipt.id,
          failure ? "rejected" : "outcome_unknown",
          undefined,
          failure,
          retryAt,
        )) ??
        (await store.receipt(receipt.id, receipt.actor_id)) ??
        receipt
      );
    try {
      return await this.reviews.scopes.transaction(async (client) => {
        const currentRepository = await this.reviews.current(
          client,
          scope.repo,
        );
        if (observedComparison && !currentRepository.archived_at)
          await new RepositoryStore(client).upsertPull(
            scope.repo.id,
            observedComparison,
          );
        const writer = new ReviewRepository(client);
        if (review)
          await writer.upsert(scope.pull.id, review, receipt.actor_id, false);
        const complete = await writer.complete(
          receipt.id,
          "confirmed",
          evidence,
        );
        if (complete) return complete;
        throw new Error("Submission fence expired");
      });
    } catch (error) {
      const failureCode =
        typeof error === "object" &&
        error &&
        "code" in error &&
        typeof error.code === "string" &&
        /^[0-9A-Z]{5}$/.test(error.code)
          ? error.code
          : "UNKNOWN";
      this.audit("review_confirmation_deferred", {
        submission_id: receipt.id,
        pull_request_id: scope.pull.id,
        failure_code: failureCode,
      });
      // Keep the original fence. A lost local commit can only be reconciled with separately saved evidence.
      return (
        (await store.saveEvidence(receipt.id, evidence)) ??
        (await store.receipt(receipt.id, receipt.actor_id)) ??
        receipt
      );
    }
  }
}
