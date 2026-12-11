import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { PullRow } from "../repositories/repositories.store.ts";
import type { Position } from "../workspaces/workspaces.cursor.ts";
import type { Intent, ProviderReview, QueueQuery } from "./reviews.schema.ts";

type Db = Pool | PoolClient;
export type Status =
  "awaiting_review" | "approved" | "changes_requested" | "unknown";
type ReviewSummary = {
  review_status: Status;
  observed_at: Date | null;
  complete: boolean;
  pending_my_review: boolean | null;
  latest_activity_at: Date;
};
type Assignment = {
  pull_request_id: string;
  reviewer_id: string;
  assigned_at: Date;
  display_name: string;
};
type Review = {
  id: string;
  pull_request_id: string;
  github_review_id: string;
  reviewer_github_id: string;
  state: string;
  submitted_at: Date;
  synced_at: Date;
  commit_sha: string | null;
  body: string | null;
};
export type Receipt = {
  id: string;
  pull_request_id: string;
  actor_id: string;
  github_actor_id: string;
  operation: Intent["operation"];
  fingerprint: Buffer;
  status: "pending" | "confirmed" | "rejected" | "outcome_unknown";
  provider_id: string | null;
  result_state: string | null;
  result_commit_sha: string | null;
  revision_observation: string | null;
  provider_submitted_at: Date | null;
  failure_code: string | null;
  retry_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

const eligible = `FROM codesync.review_assignments a
 JOIN codesync.project_members m ON m.project_id=r.project_id AND m.user_id=a.reviewer_id
 JOIN codesync.profiles u ON u.user_id=a.reviewer_id WHERE a.pull_request_id=p.id`;
const reviewProjection = `
 LEFT JOIN codesync.review_coverage c ON c.pull_request_id=p.id
 LEFT JOIN codesync.github_user_links l ON l.user_id=$1
 LEFT JOIN LATERAL (
   SELECT max(e.submitted_at) AS latest FROM codesync.review_events e WHERE e.pull_request_id=p.id
 ) h ON true
 LEFT JOIN LATERAL (
   SELECT bool_or(e.state='CHANGES_REQUESTED') AS changes,
     bool_or(e.state='APPROVED') AS approved,
     bool_or(e.state='DISMISSED' AND e.original_state IS NULL) AS ambiguous,
     bool_or(e.reviewer_github_id=l.github_user_id AND e.state IN ('APPROVED','CHANGES_REQUESTED')) AS decided
   FROM (
     SELECT DISTINCT ON (e.reviewer_github_id) e.*
     FROM codesync.review_events e
     WHERE e.pull_request_id=p.id AND (e.commit_sha=p.head_sha OR
       (e.state='DISMISSED' AND e.original_state IS NULL AND e.commit_sha IS NULL))
       AND e.reviewer_github_id IS DISTINCT FROM p.author_github_id
       AND (e.state IN ('APPROVED','CHANGES_REQUESTED') OR
         (e.state='DISMISSED' AND e.original_state IS DISTINCT FROM 'COMMENTED'))
     ORDER BY e.reviewer_github_id,e.submitted_at DESC,e.github_review_id DESC
   ) e
 ) d ON true
 LEFT JOIN LATERAL (
   SELECT max(a.assigned_at) AS latest,coalesce(bool_or(a.reviewer_id=$1),false) AS mine ${eligible}
 ) a ON true
 CROSS JOIN LATERAL (
   SELECT coalesce(c.complete AND c.head_sha=p.head_sha AND c.base_sha=p.base_sha AND
     c.observed_at > statement_timestamp()-interval '24 hours' AND NOT coalesce(d.ambiguous,false)
     AND p.author_github_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM codesync.webhook_deliveries w
       WHERE w.event='pull_request_review' AND w.github_repo_id=r.github_repo_id
         AND w.status IN ('pending','processing','retry_scheduled','failed') AND w.payload->>'pr'=p.github_pr_id::text
     ),false) AS complete
 ) coverage`;
const projected = `CASE WHEN NOT coverage.complete THEN 'unknown'
   WHEN d.changes THEN 'changes_requested' WHEN d.approved THEN 'approved' ELSE 'awaiting_review' END AS review_status,
 c.observed_at,coverage.complete,CASE WHEN NOT a.mine OR p.state<>'open' OR l.github_user_id=p.author_github_id THEN false
   WHEN NOT coverage.complete OR l.github_user_id IS NULL THEN NULL ELSE NOT coalesce(d.decided,false) END AS pending_my_review,
 greatest(p.provider_updated_at,h.latest,a.latest) AS latest_activity_at`;

export class ReviewRepository {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  async queue(
    user: string,
    query: QueueQuery,
    after: Position | null,
    limit: number,
  ) {
    const result = await this.db.query<
      PullRow &
        ReviewSummary & {
          full_name: string;
          activity_key: string;
          reviewers: Assignment[];
        }
    >(
      `
      SELECT x.*, x.latest_activity_at::text AS activity_key,
        ARRAY(SELECT row_to_json(t) FROM (
          SELECT a.pull_request_id,a.reviewer_id,a.assigned_at,u.display_name ${eligible}
          ORDER BY a.assigned_at DESC,a.reviewer_id DESC LIMIT 4
        ) t) AS reviewers
      FROM (
        SELECT p.*,r.full_name,${projected},a.mine
        FROM codesync.repositories r
        JOIN codesync.github_installations i ON (i.id,i.workspace_id)=(r.installation_id,r.workspace_id)
        JOIN codesync.pull_requests p ON p.repository_id=r.id
        ${reviewProjection}
        WHERE (r.workspace_id,r.project_id)=($2,$3) AND ($4::uuid IS NULL OR r.id=$4)
          AND r.access_status='allowed' AND i.access_status='allowed'
          AND r.last_verified_at > statement_timestamp()-interval '60 seconds'
          AND NOT EXISTS (SELECT 1 FROM codesync.webhook_deliveries w WHERE w.access_gate_pending
              AND w.github_installation_id=i.github_installation_id AND (w.github_repo_id IS NULL OR w.github_repo_id=r.github_repo_id))
          AND ($5='all' OR p.state=$5)
          AND ($6::text IS NULL OR strpos(lower(p.title),lower($6))>0
            OR strpos(lower(r.full_name),lower($6))>0 OR p.number::text=$6)
      ) x JOIN codesync.pull_requests p ON p.id=x.id
        JOIN codesync.repositories r ON r.id=p.repository_id
      WHERE ($7::text IS NULL OR x.review_status=$7) AND (NOT $8::boolean OR x.mine)
        AND ($9::timestamptz IS NULL OR (x.latest_activity_at,x.id)<($9::timestamptz,$10::uuid))
      ORDER BY x.latest_activity_at DESC,x.id DESC LIMIT $11`,
      [
        user,
        query.workspace_id,
        query.project_id,
        query.repository_id ?? null,
        query.state,
        query.q ?? null,
        query.review_status ?? null,
        query.assigned_to_me === true,
        after?.key ?? null,
        after?.id ?? null,
        limit,
      ],
    );
    return result.rows;
  }

  async summary(user: string, id: string) {
    return (
      await this.db.query<ReviewSummary>(
        `SELECT ${projected} FROM codesync.pull_requests p
      JOIN codesync.repositories r ON r.id=p.repository_id ${reviewProjection} WHERE p.id=$2`,
        [user, id],
      )
    ).rows[0];
  }

  async assignments(id: string) {
    return (
      await this.db.query<Assignment>(
        `SELECT a.pull_request_id,a.reviewer_id,a.assigned_at,u.display_name
      FROM codesync.pull_requests p JOIN codesync.repositories r ON r.id=p.repository_id
      CROSS JOIN LATERAL (SELECT a.* ${eligible} ORDER BY a.assigned_at DESC,a.reviewer_id DESC LIMIT 10) a
      JOIN codesync.profiles u ON u.user_id=a.reviewer_id WHERE p.id=$1
      ORDER BY a.assigned_at DESC,a.reviewer_id DESC`,
        [id],
      )
    ).rows;
  }

  async changeAssignment(
    id: string,
    target: string,
    actor: string,
    remove: boolean,
  ) {
    const query = remove
      ? "DELETE FROM codesync.review_assignments WHERE pull_request_id=$1 AND reviewer_id=$2"
      : "INSERT INTO codesync.review_assignments(pull_request_id,reviewer_id,assigned_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING";
    return Boolean(
      (await this.db.query(query, remove ? [id, target] : [id, target, actor]))
        .rowCount,
    );
  }

  async history(id: string, after: Position | null, limit: number) {
    return (
      await this.db.query<Review & { history_key: string }>(
        `
      SELECT id,pull_request_id,github_review_id,reviewer_github_id,state,submitted_at,synced_at,commit_sha,body,
        submitted_at::text || '/' || github_review_id::text AS history_key FROM codesync.review_events
      WHERE pull_request_id=$1 AND ($2::timestamptz IS NULL OR (submitted_at,github_review_id)<($2::timestamptz,$3::bigint))
      ORDER BY submitted_at DESC,github_review_id DESC LIMIT $4`,
        [
          id,
          after?.key.split("/")[0] ?? null,
          after?.key.split("/")[1] ?? null,
          limit,
        ],
      )
    ).rows;
  }

  async byKey(id: string, actor: string, key: string) {
    return (
      await this.db.query<Receipt>(
        "SELECT * FROM codesync.review_submissions WHERE pull_request_id=$1 AND actor_id=$2 AND idempotency_key=$3",
        [id, actor, key],
      )
    ).rows[0];
  }

  async receipt(id: string, actor: string) {
    return (
      await this.db.query<Receipt>(
        "SELECT * FROM codesync.review_submissions WHERE id=$1 AND actor_id=$2",
        [id, actor],
      )
    ).rows[0];
  }

  async unresolved(id: string, actor: string) {
    return (
      await this.db.query<Receipt>(
        `SELECT * FROM codesync.review_submissions WHERE pull_request_id=$1 AND actor_id=$2
      AND status IN ('pending','outcome_unknown') ORDER BY created_at DESC,id DESC LIMIT 10`,
        [id, actor],
      )
    ).rows;
  }

  async expire(pr?: string, actor?: string) {
    await this.db.query(
      `UPDATE codesync.review_submissions SET status='outcome_unknown',dispatch_until=NULL,updated_at=statement_timestamp()
      WHERE id IN (SELECT id FROM codesync.review_submissions WHERE status='pending'
        AND dispatch_until<=statement_timestamp() AND ($1::uuid IS NULL OR pull_request_id=$1)
        AND ($2::uuid IS NULL OR actor_id=$2) ORDER BY dispatch_until LIMIT 50 FOR UPDATE SKIP LOCKED)`,
      [pr ?? null, actor ?? null],
    );
  }

  async claim(
    pr: string,
    actor: string,
    key: string,
    github: string,
    digest: Buffer,
    value: Intent,
  ) {
    return (
      await this.db.query<Receipt>(
        `INSERT INTO codesync.review_submissions
      (id,pull_request_id,actor_id,idempotency_key,github_actor_id,fingerprint,operation,status,expected_head_sha,expected_base_sha,dispatch_until)
      VALUES ($1,$2,$3,$4,$5,$6,$7,'pending',$8,$9,statement_timestamp()+interval '30 seconds')
      ON CONFLICT DO NOTHING RETURNING *`,
        [
          randomUUID(),
          pr,
          actor,
          key,
          github,
          digest,
          value.operation,
          value.operation === "review" ? value.expected_head_sha : null,
          value.operation === "review" ? value.expected_base_sha : null,
        ],
      )
    ).rows[0];
  }

  async saveEvidence(
    id: string,
    value: { id: string; at: string; state?: string },
  ) {
    return (
      await this.db.query<Receipt>(
        `UPDATE codesync.review_submissions
      SET status='outcome_unknown',dispatch_until=NULL,evidence_id=$2,evidence_at=$3,evidence_state=$4,
        reconcile_at=statement_timestamp(),updated_at=statement_timestamp()
      WHERE id=$1 AND status IN ('pending','outcome_unknown') AND evidence_id IS NULL RETURNING *`,
        [id, value.id, value.at, value.state ?? null],
      )
    ).rows[0];
  }

  async complete(
    id: string,
    status: Receipt["status"],
    result?: {
      id: string;
      at: string;
      state?: string;
      commit?: string;
      revision?: string;
    },
    code?: string,
    retryAt?: Date,
  ) {
    return (
      await this.db.query<Receipt>(
        `UPDATE codesync.review_submissions SET status=$2,dispatch_until=NULL,
      provider_id=$3::bigint,provider_submitted_at=$4,result_state=$5::text,result_commit_sha=$6,
      provider_review_id=CASE WHEN $5::text IS NULL THEN NULL ELSE $3::bigint END,
      revision_observation=$7,failure_code=$8,retry_at=$9,updated_at=statement_timestamp()
      WHERE id=$1 AND status='pending' AND dispatch_until>statement_timestamp() RETURNING *`,
        [
          id,
          status,
          result?.id ?? null,
          result?.at ?? null,
          result?.state ?? null,
          result?.commit ?? null,
          result?.revision ?? null,
          code ?? null,
          retryAt ?? null,
        ],
      )
    ).rows[0];
  }

  async upsert(
    pr: string,
    review: ProviderReview,
    actor: string | null,
    authoritative: boolean,
  ) {
    if (!review.user || !review.submitted_at || review.state === "PENDING")
      return;
    const body =
      review.body &&
      Buffer.byteLength(review.body) <= 65536 &&
      !review.body.includes("\0")
        ? review.body
        : null;
    const result = await this.db.query(
      `INSERT INTO codesync.review_events
      (id,pull_request_id,github_review_id,reviewer_github_id,actor_id,state,original_state,commit_sha,body,submitted_at)
      VALUES ($1,$2,$3,$4,$5,$6::text,CASE WHEN $6::text='DISMISSED' THEN NULL ELSE $6::text END,$7,$8,$9)
      ON CONFLICT (github_review_id) DO UPDATE SET
        state=CASE WHEN $10 THEN EXCLUDED.state ELSE review_events.state END,
        body=CASE WHEN $10 THEN EXCLUDED.body ELSE review_events.body END,
        synced_at=CASE WHEN $10 THEN statement_timestamp() ELSE review_events.synced_at END,
        original_state=coalesce(review_events.original_state,EXCLUDED.original_state),
        actor_id=coalesce(review_events.actor_id,EXCLUDED.actor_id)
      WHERE review_events.pull_request_id=EXCLUDED.pull_request_id
        AND review_events.reviewer_github_id=EXCLUDED.reviewer_github_id`,
      [
        randomUUID(),
        pr,
        review.id,
        review.user.id,
        actor,
        review.state,
        review.commit_id ?? null,
        body,
        review.submitted_at,
        authoritative,
      ],
    );
    if (!result.rowCount)
      throw new Error("Conflicting GitHub review scope or actor");
  }
}
