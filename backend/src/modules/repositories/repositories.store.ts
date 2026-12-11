import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import {
  installation,
  repository,
  commits,
  pull,
} from "../../integrations/github/github.schema.ts";

export type Scope = { workspace_id: string; project_id: string };
export type InstallRow = {
  id: string;
  workspace_id: string;
  github_installation_id: string;
  account_github_id: string;
  account_login: string;
  access_status: string;
  access_epoch: string;
  gated: boolean;
  created_at: Date;
};
export type RepositoryRow = Scope & {
  id: string;
  installation_id: string;
  github_installation_id: string;
  github_repo_id: string;
  full_name: string;
  visibility: string;
  default_branch: string | null;
  access_status: string;
  install_status: string;
  gated: boolean;
  access_epoch: string;
  projection_revision: string;
  archived_at: Date | null;
  created_at: Date;
  sync_status: string;
  sync_checkpoint: unknown;
  sync_failures: number;
  sync_next_attempt_at: Date | null;
  sync_lease_token: string | null;
  last_attempted_at: Date | null;
  synced_at: Date | null;
  last_provider_observed_at: Date | null;
  last_verified_at: Date;
  coverage_gap: boolean;
};
export type ProviderRepo = z.infer<typeof repository>;
export type PullRow = {
  id: string;
  repository_id: string;
  github_pr_id: string;
  number: string;
  title: string;
  state: "open" | "closed" | "merged";
  head_ref: string;
  base_ref: string;
  head_sha: string;
  base_sha: string;
  author_github_id: string | null;
  provider_created_at: Date;
  provider_updated_at: Date;
  provider_closed_at: Date | null;
  merged_at: Date | null;
};

export function pullSummary(row: PullRow) {
  const {
    id,
    repository_id,
    number,
    title,
    state,
    head_ref,
    base_ref,
    head_sha,
    base_sha,
    author_github_id,
    provider_created_at,
    provider_updated_at,
    provider_closed_at,
    merged_at,
  } = row;
  return {
    id,
    repository_id,
    number,
    title,
    state,
    head_ref,
    base_ref,
    head_sha,
    base_sha,
    author_github_id,
    provider_created_at,
    provider_updated_at,
    provider_closed_at,
    merged_at,
  };
}

const repoSelect = `SELECT r.*, i.github_installation_id, i.access_status AS install_status,
 i.access_epoch, p.archived_at,
 EXISTS (SELECT 1 FROM codesync.webhook_deliveries w WHERE w.access_gate_pending
   AND w.github_installation_id = i.github_installation_id
   AND (w.github_repo_id IS NULL OR w.github_repo_id = r.github_repo_id)) AS gated
 FROM codesync.repositories r
 JOIN codesync.github_installations i ON (i.workspace_id, i.id) = (r.workspace_id, r.installation_id)
 JOIN codesync.projects p ON (p.workspace_id, p.id) = (r.workspace_id, r.project_id)`;

export class RepositoryStore {
  private readonly db: Pool | PoolClient;
  constructor(db: Pool | PoolClient) {
    this.db = db;
  }

  async pull(id: string) {
    return (
      await this.db.query<PullRow>(
        "SELECT * FROM codesync.pull_requests WHERE id=$1",
        [id],
      )
    ).rows[0];
  }

  async providerPull(repository: string, number: string) {
    return (
      await this.db.query<PullRow>(
        "SELECT * FROM codesync.pull_requests WHERE repository_id=$1 AND number=$2",
        [repository, number],
      )
    ).rows[0];
  }

  async find(id: string) {
    return (
      await this.db.query<RepositoryRow>(repoSelect + " WHERE r.id = $1", [id])
    ).rows[0];
  }
  async providerFind(installId: string, repoId: string) {
    return (
      await this.db.query<RepositoryRow>(
        repoSelect +
          " WHERE i.github_installation_id = $1 AND r.github_repo_id = $2",
        [installId, repoId],
      )
    ).rows[0];
  }
  async list(
    scope: Scope,
    key: string | null,
    id: string | null,
    limit: number,
  ) {
    return (
      await this.db.query<RepositoryRow>(
        repoSelect +
          `
      WHERE (r.workspace_id,r.project_id) = ($1,$2)
        AND ($3::timestamptz IS NULL OR (r.created_at,r.id) < ($3::timestamptz,$4::uuid))
      ORDER BY r.created_at DESC,r.id DESC LIMIT $5`,
        [scope.workspace_id, scope.project_id, key, id, limit],
      )
    ).rows;
  }
  async installs(
    workspace: string,
    key: string | null,
    id: string | null,
    limit: number,
  ) {
    return (
      await this.db.query<InstallRow>(
        `SELECT i.*,
      EXISTS (SELECT 1 FROM codesync.webhook_deliveries w WHERE w.access_gate_pending
        AND w.github_installation_id = i.github_installation_id AND w.github_repo_id IS NULL) AS gated
      FROM codesync.github_installations i WHERE workspace_id=$1
        AND ($2::timestamptz IS NULL OR (created_at,id) < ($2::timestamptz,$3::uuid))
      ORDER BY created_at DESC,id DESC LIMIT $4`,
        [workspace, key, id, limit],
      )
    ).rows;
  }
  async install(workspace: string, id: string) {
    return (
      await this.db.query<InstallRow>(
        `SELECT i.*,
      EXISTS (SELECT 1 FROM codesync.webhook_deliveries w WHERE w.access_gate_pending
        AND w.github_installation_id = i.github_installation_id AND w.github_repo_id IS NULL) AS gated
      FROM codesync.github_installations i WHERE workspace_id=$1 AND id=$2`,
        [workspace, id],
      )
    ).rows[0];
  }
  async gate(installId: string, repoId: string | null) {
    return (
      (
        await this.db.query(
          `SELECT 1 FROM codesync.webhook_deliveries
      WHERE access_gate_pending AND github_installation_id=$1
        AND (github_repo_id IS NULL OR github_repo_id=$2) LIMIT 1`,
          [installId, repoId],
        )
      ).rowCount !== 0
    );
  }
  async bind(workspace: string, provider: z.infer<typeof installation>) {
    // The provider key has no local row yet on the first binding.
    await this.db.query("SELECT pg_advisory_xact_lock($1::bigint)", [
      provider.id,
    ]);
    if (await this.gate(provider.id, null)) return false;
    return (
      (
        await this.db.query(
          `INSERT INTO codesync.github_installations
      (id,workspace_id,github_installation_id,github_app_id,account_github_id,account_login)
      VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (github_installation_id) DO UPDATE SET account_login=EXCLUDED.account_login,
        last_verified_at=statement_timestamp(), updated_at=statement_timestamp(), access_status='allowed',
        access_epoch=github_installations.access_epoch+1
      WHERE github_installations.workspace_id=EXCLUDED.workspace_id
        AND github_installations.account_github_id=EXCLUDED.account_github_id
        AND github_installations.github_app_id=EXCLUDED.github_app_id
      RETURNING id`,
          [
            randomUUID(),
            workspace,
            provider.id,
            provider.app_id,
            provider.account.id,
            provider.account.login,
          ],
        )
      ).rowCount === 1
    );
  }
  async link(scope: Scope, install: InstallRow, provider: ProviderRepo) {
    await this.db.query("SELECT pg_advisory_xact_lock($1::bigint)", [
      install.github_installation_id,
    ]);
    const current = await this.install(scope.workspace_id, install.id);
    if (
      !current ||
      current.access_epoch !== install.access_epoch ||
      current.access_status !== "allowed" ||
      (await this.gate(install.github_installation_id, provider.id))
    )
      return null;
    const id = randomUUID();
    const result = await this.db.query(
      `INSERT INTO codesync.repositories
      (id,workspace_id,project_id,installation_id,github_repo_id,full_name,visibility,default_branch)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (github_repo_id) DO NOTHING`,
      [
        id,
        scope.workspace_id,
        scope.project_id,
        install.id,
        provider.id,
        fullName(provider),
        provider.visibility,
        provider.default_branch,
      ],
    );
    return result.rowCount === 1 ? id : undefined;
  }
  async alreadyLinked(scope: Scope, providerId: string) {
    return (
      (
        await this.db.query(
          `SELECT 1 FROM codesync.repositories
      WHERE workspace_id=$1 AND project_id=$2 AND github_repo_id=$3`,
          [scope.workspace_id, scope.project_id, providerId],
        )
      ).rowCount === 1
    );
  }
  async observe(row: RepositoryRow, provider: ProviderRepo) {
    return (
      (
        await this.db.query(
          `UPDATE codesync.repositories SET full_name=$2, visibility=$3,
      default_branch=$4, last_verified_at=statement_timestamp(), updated_at=statement_timestamp(),
      projection_revision=projection_revision+CASE WHEN (full_name,visibility,default_branch)
        IS DISTINCT FROM ($2::text,$3::text,$4::text) THEN 1 ELSE 0 END
      WHERE id=$1 AND projection_revision=$5`,
          [
            row.id,
            fullName(provider),
            provider.visibility,
            provider.default_branch,
            row.projection_revision,
          ],
        )
      ).rowCount === 1
    );
  }
  async commits(
    repo: string,
    key: string | null,
    sha: string | null,
    limit: number,
  ) {
    return (
      await this.db.query<{
        sha: string;
        committed_at: Date;
        message: string;
        author_github_id: string | null;
        provider_authored_at: Date | null;
      }>(
        `
      SELECT sha,message,author_github_id,committed_at,provider_authored_at FROM codesync.commits
      WHERE repository_id=$1 AND ($2::timestamptz IS NULL OR (committed_at,sha)<($2::timestamptz,$3))
      ORDER BY committed_at DESC,sha DESC LIMIT $4`,
        [repo, key, sha, limit],
      )
    ).rows;
  }
  async pulls(
    repo: string,
    state: string | null,
    key: string | null,
    number: string | null,
    limit: number,
  ) {
    return (
      await this.db.query<{
        id: string;
        number: string;
        provider_created_at: Date;
        title: string;
        state: string;
      }>(
        `
      SELECT id,github_pr_id,number,title,state,author_github_id,head_ref,base_ref,head_sha,base_sha,
        provider_created_at,provider_updated_at,provider_closed_at,merged_at,last_synced_at
      FROM codesync.pull_requests WHERE repository_id=$1 AND ($2::text IS NULL OR state=$2)
        AND ($3::timestamptz IS NULL OR (provider_created_at,number)<($3::timestamptz,$4::bigint))
      ORDER BY provider_created_at DESC,number DESC LIMIT $5`,
        [repo, state, key, number, limit],
      )
    ).rows;
  }
  async upsertCommit(id: string, value: z.infer<typeof commits>[number]) {
    await this.db.query(
      `INSERT INTO codesync.commits
      (repository_id,sha,message,author_github_id,provider_authored_at,committed_at)
      VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (repository_id,sha) DO UPDATE
      SET author_github_id=COALESCE(EXCLUDED.author_github_id,commits.author_github_id),
          updated_at=statement_timestamp(),last_synced_at=statement_timestamp()`,
      [
        id,
        value.sha,
        value.commit.message,
        value.author?.id ?? null,
        value.commit.author?.date ?? null,
        value.commit.committer.date,
      ],
    );
  }
  async upsertPull(id: string, value: z.infer<typeof pull>) {
    const result = await this.db.query(
      `INSERT INTO codesync.pull_requests
      (id,repository_id,github_pr_id,number,title,state,author_github_id,head_ref,base_ref,head_sha,base_sha,
        provider_created_at,provider_updated_at,provider_closed_at,merged_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
      ON CONFLICT (repository_id,number) DO UPDATE SET title=EXCLUDED.title,state=EXCLUDED.state,
        author_github_id=EXCLUDED.author_github_id,head_ref=EXCLUDED.head_ref,base_ref=EXCLUDED.base_ref,
        head_sha=EXCLUDED.head_sha,base_sha=EXCLUDED.base_sha,provider_updated_at=EXCLUDED.provider_updated_at,
        provider_closed_at=EXCLUDED.provider_closed_at,merged_at=EXCLUDED.merged_at,
        updated_at=statement_timestamp(),last_synced_at=statement_timestamp()
      WHERE pull_requests.github_pr_id=EXCLUDED.github_pr_id
        AND pull_requests.provider_updated_at<=EXCLUDED.provider_updated_at RETURNING id`,
      [
        randomUUID(),
        id,
        value.id,
        value.number,
        value.title,
        value.merged_at ? "merged" : value.state,
        value.user?.id ?? null,
        value.head.ref,
        value.base.ref,
        value.head.sha,
        value.base.sha,
        value.created_at,
        value.updated_at,
        value.closed_at,
        value.merged_at,
      ],
    );
    if (!result.rowCount) {
      const existing = await this.db.query(
        `SELECT 1 FROM codesync.pull_requests
        WHERE repository_id=$1 AND number=$2 AND github_pr_id=$3`,
        [id, value.number, value.id],
      );
      if (!existing.rowCount) throw new Error("GitHub PR identity conflict");
    }
  }
}

export const fullName = (value: ProviderRepo) =>
  value.owner.login + "/" + value.name;
export const providerPath = (full: string) =>
  "/repos/" + full.split("/").map(encodeURIComponent).join("/");
export const providerAllowed = (row: RepositoryRow) =>
  row.access_status === "allowed" &&
  row.install_status === "allowed" &&
  !row.gated;
