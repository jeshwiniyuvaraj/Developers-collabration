import { z } from "zod";
import { providerId } from "../../integrations/github/github.schema.ts";
import { invalid } from "../../middleware/errors.ts";
import type { ProjectActor } from "../projects/projects.service.ts";
import { missingRepository } from "../repositories/repositories.scope.ts";
import type { RepositoryScope } from "../repositories/repositories.scope.ts";
import {
  providerAllowed,
  RepositoryStore,
} from "../repositories/repositories.store.ts";
import { uuid } from "../workspaces/workspaces.schema.ts";

const scope = z
  .strictObject({
    workspace_id: uuid,
    project_id: uuid,
    repository_id: uuid,
    from: z.iso.datetime(),
    to: z.iso.datetime(),
    limit: z.number().int().min(1).max(100),
    after: z
      .object({
        submitted_at: z.iso.datetime(),
        github_review_id: providerId,
      })
      .optional(),
  })
  .refine(({ from, to }) => Date.parse(from) < Date.parse(to));

export function reviewFacts(authorization: RepositoryScope) {
  return async (caller: ProjectActor, input: unknown) => {
    const result = scope.safeParse(input);
    if (!result.success) throw invalid();
    const query = result.data;
    const actor = { ...caller, budget: () => undefined };
    return authorization.transaction(async (client) => {
      const before = await authorization.project(client, query, actor, "read");
      const repo = await new RepositoryStore(client).find(query.repository_id);
      if (
        !repo ||
        repo.workspace_id !== query.workspace_id ||
        repo.project_id !== query.project_id ||
        !providerAllowed(repo)
      )
        throw missingRepository();
      if (Date.now() - repo.last_verified_at.getTime() > 60_000)
        return { items: [], coverage: "unavailable", has_more: false };
      const data = await client.query<{
        github_review_id: string;
        pull_request_id: string;
        reviewer_github_id: string;
        author_github_id: string | null;
        actor_id: string | null;
        submitted_at: string;
        pull_created_at: Date;
        state: string;
        coverage: string;
      }>(
        `SELECT e.github_review_id,e.pull_request_id,e.reviewer_github_id,p.author_github_id,
        CASE WHEN $6::boolean OR e.actor_id=$7 THEN e.actor_id END AS actor_id,
        to_char(e.submitted_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS submitted_at,
        p.provider_created_at AS pull_created_at,e.state,
        CASE WHEN c.complete AND c.head_sha=p.head_sha AND c.base_sha=p.base_sha AND
          c.observed_at>statement_timestamp()-interval '24 hours' THEN 'current' ELSE 'partial' END AS coverage
        FROM codesync.review_events e JOIN codesync.pull_requests p ON p.id=e.pull_request_id
        LEFT JOIN codesync.review_coverage c ON c.pull_request_id=p.id
        WHERE p.repository_id=$1 AND e.submitted_at >= $2 AND e.submitted_at < $3
          AND ($4::timestamptz IS NULL OR (e.submitted_at,e.github_review_id)<($4::timestamptz,$5::bigint))
        ORDER BY e.submitted_at DESC,e.github_review_id DESC LIMIT $8`,
        [
          repo.id,
          query.from,
          query.to,
          query.after?.submitted_at ?? null,
          query.after?.github_review_id ?? null,
          before.access.manager,
          caller.principal.userId,
          query.limit + 1,
        ],
      );
      const current = await new RepositoryStore(client).find(repo.id);
      const after = await authorization.project(client, query, actor, "read");
      if (
        !current ||
        !providerAllowed(current) ||
        current.access_epoch !== repo.access_epoch ||
        before.access.manager !== after.access.manager
      )
        throw missingRepository();
      const complete = await client.query(
        `SELECT 1 FROM codesync.pull_requests p
        LEFT JOIN codesync.review_coverage c ON c.pull_request_id=p.id
        WHERE p.repository_id=$1 AND p.provider_created_at<$2 AND (
          c.complete IS DISTINCT FROM true OR c.head_sha<>p.head_sha OR c.base_sha<>p.base_sha
          OR c.observed_at<=statement_timestamp()-interval '24 hours') LIMIT 1`,
        [repo.id, query.to],
      );
      return {
        items: data.rows.slice(0, query.limit),
        has_more: data.rows.length > query.limit,
        coverage:
          !complete.rowCount &&
          !data.rows.some((row) => row.coverage === "partial")
            ? "current"
            : "partial",
      };
    });
  };
}
