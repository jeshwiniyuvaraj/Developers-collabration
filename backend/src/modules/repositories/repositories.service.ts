import { createHmac } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import {
  accessRevoked,
  GitHubFailure,
} from "../../integrations/github/github.client.ts";
import type { GitHubClient } from "../../integrations/github/github.client.ts";
import {
  branches,
  sha,
  repository,
  tree,
} from "../../integrations/github/github.schema.ts";
import { HttpError, invalid, unavailable } from "../../middleware/errors.ts";
import { equalsSecret } from "../auth/auth.crypto.ts";
import type {
  Pagination,
  WorkspaceCursors,
} from "../workspaces/workspaces.cursor.ts";
import { WorkspaceRepository } from "../workspaces/workspaces.repository.ts";
import { filePath, fileQuery } from "./repositories.schema.ts";
import { missingRepository } from "./repositories.scope.ts";
import type { RepositoryActor, RepositoryScope } from "./repositories.scope.ts";
import {
  fullName,
  providerAllowed,
  providerPath,
  RepositoryStore,
} from "./repositories.store.ts";
import type {
  InstallRow,
  ProviderRepo,
  RepositoryRow,
  Scope,
} from "./repositories.store.ts";

const emptyPath = () =>
  new HttpError(
    404,
    "REPOSITORY_REF_OR_PATH_NOT_FOUND",
    "This branch or path is unavailable.",
  );
const archived = () =>
  new HttpError(
    409,
    "PROJECT_ARCHIVED",
    "Live browsing is unavailable for archived projects.",
  );
const object = z.object({ tree: z.object({ sha }) });
const blob = z.object({
  encoding: z.literal("base64"),
  content: z.string(),
  size: z.number().int().nonnegative(),
});
const providerRow = (value: ProviderRepo) => ({
  github_repo_id: value.id,
  full_name: fullName(value),
  visibility: value.visibility,
  default_branch: value.default_branch,
});
const allowedInstall = (row: InstallRow | undefined) => {
  if (!row || row.gated || row.access_status !== "allowed")
    throw missingRepository();
  return row;
};
const accessWindow = 60_000;

export function freshness(row: RepositoryRow, providerConfigured = true) {
  const accessStatus = !providerAllowed(row)
    ? row.access_status === "revoked" || row.install_status === "revoked"
      ? "revoked"
      : "hold"
    : providerConfigured &&
        Date.now() - row.last_verified_at.getTime() <= accessWindow
      ? "allowed"
      : "unverified";
  const stale =
    row.coverage_gap ||
    Boolean(row.synced_at && Date.now() - row.synced_at.getTime() > 86_400_000);
  return {
    sync_status:
      accessStatus === "revoked"
        ? "access_revoked"
        : stale && row.sync_status === "synced"
          ? "stale"
          : row.sync_status,
    coverage:
      row.synced_at && !row.coverage_gap
        ? "bounded"
        : row.last_attempted_at
          ? "partial"
          : "pending",
    access_status: accessStatus,
    last_attempted_at: row.last_attempted_at,
    last_successful_sync_at: row.synced_at,
    last_verified_at: row.last_verified_at,
    retry_at: row.sync_next_attempt_at,
  };
}

function summary(row: RepositoryRow, providerConfigured = true) {
  const status = freshness(row, providerConfigured);
  const show = status.access_status === "allowed";
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    project_id: row.project_id,
    full_name: show ? row.full_name : null,
    visibility: show ? row.visibility : null,
    default_branch: show ? row.default_branch : null,
    archive_state: row.archived_at ? "archived" : "active",
    link_status: "linked",
    access_status: status.access_status,
    freshness: status,
  };
}

export class Repositories {
  private readonly pool: Pool;
  private readonly scopes: RepositoryScope;
  private readonly cursors: WorkspaceCursors;
  private readonly secret: Buffer;
  private readonly github: GitHubClient | undefined;
  constructor(
    pool: Pool,
    scopes: RepositoryScope,
    cursors: WorkspaceCursors,
    secret: string,
    github?: GitHubClient,
  ) {
    this.pool = pool;
    this.scopes = scopes;
    this.cursors = cursors;
    this.secret = Buffer.from(secret, "base64url");
    this.github = github;
  }
  private client() {
    if (!this.github)
      throw unavailable("GitHub App connection is not configured.");
    return this.github;
  }
  async list(actor: RepositoryActor, scope: Scope, page: Pagination) {
    actor.budget(scope.workspace_id);
    return this.scopes.transaction(async (client) => {
      const target = await this.scopes.project(client, scope, actor, "read");
      const result = await this.cursors.page(
        [
          "repo-list",
          actor.principal.userId,
          scope.workspace_id,
          scope.project_id,
        ],
        page,
        async (after, count) =>
          (
            await new RepositoryStore(client).list(
              scope,
              after?.key ?? null,
              after?.id ?? null,
              count,
            )
          ).map((row) => ({
            item: summary(row, Boolean(this.github)),
            position: { key: row.created_at.toISOString(), id: row.id },
          })),
      );
      const member = await new WorkspaceRepository(client).details(
        scope.workspace_id,
        actor.principal.userId,
      );
      const canLink =
        target.access.manager &&
        !target.project.archived_at &&
        Boolean(this.github);
      return {
        ...result,
        can_link: canLink,
        configured: Boolean(this.github),
        can_connect:
          canLink && (member?.role === "owner" || member?.role === "admin"),
      };
    });
  }
  async installs(actor: RepositoryActor, scope: Scope, page: Pagination) {
    actor.budget(scope.workspace_id);
    return this.scopes.transaction(async (client) => {
      await this.scopes.project(client, scope, actor, "discover");
      return this.cursors.page(
        [
          "repo-installs",
          actor.principal.userId,
          scope.workspace_id,
          scope.project_id,
        ],
        page,
        async (after, count) =>
          (
            await new RepositoryStore(client).installs(
              scope.workspace_id,
              after?.key ?? null,
              after?.id ?? null,
              count,
            )
          ).map((row) => ({
            item: {
              id: row.id,
              account_login: row.account_login,
              account_type: "User",
              access_status: row.gated ? "hold" : row.access_status,
            },
            position: { key: row.created_at.toISOString(), id: row.id },
          })),
      );
    });
  }
  private async discovery(actor: RepositoryActor, scope: Scope, id: string) {
    return this.scopes.transaction(async (client) => {
      await this.scopes.project(client, scope, actor, "discover");
      return allowedInstall(
        await new RepositoryStore(client).install(scope.workspace_id, id),
      );
    });
  }
  async candidates(
    actor: RepositoryActor,
    scope: Scope,
    id: string,
    options: Pagination,
  ) {
    actor.budget(scope.workspace_id);
    const install = await this.discovery(actor, scope, id);
    const github = this.client();
    const limit = options.limit ?? 25;
    const binding = [
      "repo-candidates",
      actor.principal.userId,
      scope.workspace_id,
      scope.project_id,
      id,
      String(limit),
      install.access_epoch,
    ];
    const result = await this.remotePage(binding, options, async (page) => {
      const allowed = await github.appInstallation(
        install.github_installation_id,
      );
      if (!allowed || allowed.account.id !== install.account_github_id)
        throw missingRepository();
      const response = await github.repositories(
        install.github_installation_id,
        page,
        limit,
      );
      return {
        items: response.value.repositories
          .map(providerRow)
          .map((item) => ({ ...item, link_eligible: true })),
        more: response.more,
      };
    });
    if (
      (await this.discovery(actor, scope, id)).access_epoch !==
      install.access_epoch
    )
      throw accessRevoked();
    return result;
  }
  private signature(binding: string[], data: string) {
    return createHmac("sha256", this.secret)
      .update(JSON.stringify(["m05", binding, data]))
      .digest("base64url");
  }
  private seal(binding: string[], value: string) {
    const data = Buffer.from(value).toString("base64url");
    return data + "." + this.signature(binding, data);
  }
  private unseal(binding: string[], cursor: string) {
    const [data, signature, ...extra] = cursor.split(".");
    if (
      !data ||
      !signature ||
      extra.length ||
      !equalsSecret(signature, this.signature(binding, data))
    )
      throw invalid(
        "This page or snapshot has expired. Reload the repository.",
      );
    return Buffer.from(data, "base64url").toString("utf8");
  }
  private async remotePage<T>(
    binding: string[],
    options: Pagination,
    load: (page: number) => Promise<{ items: T[]; more: boolean }>,
  ) {
    const value = options.cursor
      ? this.unseal(binding, options.cursor).split(":")
      : ["1", String(Date.now() + 600_000)];
    const page = Number(value[0]);
    const expiry = Number(value[1]);
    if (
      !Number.isInteger(page) ||
      page < 1 ||
      page > 100 ||
      !(expiry > Date.now())
    )
      throw invalid("This page link is invalid. Start from the first page.");
    const result = await load(page);
    return {
      items: result.items,
      next_cursor:
        result.more && page < 100
          ? this.seal(binding, page + 1 + ":" + expiry)
          : null,
    };
  }
  async link(
    actor: RepositoryActor,
    scope: Scope,
    installId: string,
    repoId: string,
  ) {
    actor.budget(scope.workspace_id);
    const install = await this.discovery(actor, scope, installId);
    const proof = await this.client().appInstallation(
      install.github_installation_id,
    );
    if (!proof || proof.account.id !== install.account_github_id)
      throw missingRepository();
    const provider = await this.selected(
      install.github_installation_id,
      repoId,
    );
    if (!provider) throw missingRepository();
    return this.scopes.transaction(async (client) => {
      await this.scopes.project(client, scope, actor, "write");
      const store = new RepositoryStore(client);
      const id = await store.link(scope, install, provider);
      if (!id) {
        if (id === undefined && (await store.alreadyLinked(scope, repoId)))
          throw new HttpError(
            409,
            "REPOSITORY_LINK_EXISTS",
            "This repository is already linked to this project.",
          );
        throw missingRepository();
      }
      const row = await store.find(id);
      if (!row) throw unavailable();
      return { ...summary(row), installation_id: row.installation_id };
    });
  }
  async selected(installId: string, repoId: string) {
    for (let page = 1; page <= 20; page++) {
      const result = await this.client().repositories(installId, page, 100);
      const match = result.value.repositories.find(
        (item) => item.id === repoId,
      );
      if (match) return match;
      if (!result.more) return undefined;
    }
    throw unavailable(
      "GitHub repository selection exceeds the verification limit.",
    );
  }
  async canonical(row: RepositoryRow) {
    try {
      const result = await this.client().get(
        row.github_installation_id,
        providerPath(row.full_name),
        repository,
        {},
        row.github_repo_id,
      );
      if (result.value.id === row.github_repo_id) return result.value;
    } catch (error) {
      if (
        !(error instanceof GitHubFailure) ||
        ![403, 404].includes(error.status) ||
        error.retryAt
      )
        throw error;
    }
    return this.selected(row.github_installation_id, row.github_repo_id);
  }
  private async scopeItem(
    client: PoolClient,
    actor: RepositoryActor,
    id: string,
  ) {
    const row = await new RepositoryStore(client).find(id);
    if (!row) throw missingRepository();
    const { project } = await this.scopes.project(client, row, actor, "read");
    return { ...row, archived_at: project.archived_at };
  }
  private async getScoped(actor: RepositoryActor, id: string) {
    const row = await this.scopes.transaction((client) =>
      this.scopeItem(client, actor, id),
    );
    actor.budget(row.workspace_id);
    return row;
  }
  private async withAccess<T>(
    actor: RepositoryActor,
    row: RepositoryRow,
    live: boolean,
    fetch: (provider: ProviderRepo) => Promise<T>,
    finish: (
      client: PoolClient,
      current: RepositoryRow,
      value: T,
    ) => Promise<unknown>,
  ) {
    if (live && row.archived_at) throw archived();
    if (!providerAllowed(row)) throw accessRevoked();
    const provider = await this.canonical(row);
    if (!provider) throw accessRevoked();
    const value = await fetch(provider);
    return this.scopes.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [
        row.github_installation_id,
      ]);
      const current = await this.scopeItem(client, actor, row.id);
      if (
        !providerAllowed(current) ||
        current.access_epoch !== row.access_epoch
      )
        throw accessRevoked();
      if (live && current.archived_at) throw archived();
      const store = new RepositoryStore(client);
      if (!(await store.observe(row, provider)))
        throw unavailable(
          "Repository information changed. Reload and try again.",
        );
      const observed = await this.scopeItem(client, actor, row.id);
      if (live && observed.archived_at) throw archived();
      return finish(client, observed, value);
    });
  }
  async details(actor: RepositoryActor, id: string) {
    const row = await this.getScoped(actor, id);
    if (!providerAllowed(row) || !this.github)
      return summary(row, Boolean(this.github));
    try {
      return await this.withAccess(
        actor,
        row,
        false,
        async () => null,
        async (_client, current) => ({
          ...summary(current),
          installation_id: current.installation_id,
        }),
      );
    } catch (error) {
      if (
        error instanceof HttpError &&
        error.code === "REPOSITORY_ACCESS_REVOKED"
      ) {
        const current = await this.scopes.transaction((client) =>
          this.scopeItem(client, actor, id),
        );
        return summary(
          providerAllowed(current)
            ? { ...current, access_status: "hold" }
            : current,
        );
      }
      throw error;
    }
  }
  async facts(
    actor: RepositoryActor,
    id: string,
    kind: "commits" | "pulls",
    options: Pagination,
    state?: string,
  ) {
    const row = await this.getScoped(actor, id);
    return this.withAccess(
      actor,
      row,
      false,
      async () => null,
      async (client, current) => {
        const store = new RepositoryStore(client);
        const binding = [
          "repo-facts",
          kind,
          actor.principal.userId,
          row.workspace_id,
          row.project_id,
          id,
          state ?? "",
        ];
        type Fact =
          | Awaited<ReturnType<RepositoryStore["commits"]>>[number]
          | Awaited<ReturnType<RepositoryStore["pulls"]>>[number];
        const page = await this.cursors.page<Fact>(
          binding,
          options,
          async (after, count) => {
            const [time, sortKey] = after?.key.split("|") ?? [];
            if (kind === "commits")
              return (
                await store.commits(id, time ?? null, sortKey ?? null, count)
              ).map((item) => ({
                item: { ...item },
                position: {
                  key: item.committed_at.toISOString() + "|" + item.sha,
                  id,
                },
              }));
            return (
              await store.pulls(
                id,
                state ?? null,
                time ?? null,
                sortKey ?? null,
                count,
              )
            ).map((item) => ({
              item: { ...item },
              position: {
                key: item.provider_created_at.toISOString() + "|" + item.number,
                id: item.id,
              },
            }));
          },
        );
        return { ...page, freshness: freshness(current) };
      },
    );
  }
  private refBinding(row: RepositoryRow, actor: RepositoryActor) {
    return [
      "repo-ref",
      actor.principal.userId,
      row.workspace_id,
      row.project_id,
      row.id,
      row.access_epoch,
    ];
  }
  async branchList(actor: RepositoryActor, id: string, options: Pagination) {
    const row = await this.getScoped(actor, id);
    if (row.archived_at) throw archived();
    return this.withAccess(
      actor,
      row,
      true,
      async (provider) => {
        const limit = options.limit ?? 25;
        return this.remotePage(
          [...this.refBinding(row, actor), "branches", String(limit)],
          options,
          async (page) => {
            const result = await this.client().get(
              row.github_installation_id,
              providerPath(fullName(provider)) + "/branches",
              branches,
              { page: String(page), per_page: String(limit) },
              row.github_repo_id,
            );
            return {
              items: result.value.map((item) => ({
                name: item.name,
                head_sha: item.commit.sha,
                is_default: item.name === provider.default_branch,
                ref_cursor: this.seal(
                  this.refBinding(row, actor),
                  item.commit.sha + ":" + (Date.now() + 600_000),
                ),
              })),
              more: result.more,
            };
          },
        );
      },
      async (_client, _current, data) => data,
    );
  }
  async files(
    actor: RepositoryActor,
    id: string,
    options: z.infer<typeof fileQuery>,
  ) {
    const row = await this.getScoped(actor, id);
    if (row.archived_at) throw archived();
    return this.withAccess(
      actor,
      row,
      true,
      async (provider) => {
        const prefix = providerPath(fullName(provider));
        const github = this.client();
        const get = async <T>(
          path: string,
          schema: z.ZodType<T>,
          query: Record<string, string> = {},
        ) => {
          try {
            return (
              await github.get(
                row.github_installation_id,
                prefix + path,
                schema,
                query,
                row.github_repo_id,
              )
            ).value;
          } catch (error) {
            if (error instanceof GitHubFailure && error.status === 404)
              throw emptyPath();
            throw error;
          }
        };
        const path = options.path ?? "";
        let pinned = options.commit_sha;
        if (options.ref_cursor) {
          const [value, expiry] = this.unseal(
            this.refBinding(row, actor),
            options.ref_cursor,
          ).split(":");
          if (!pinned || value !== pinned || !(Number(expiry) > Date.now()))
            throw invalid("This repository snapshot has expired.");
        } else {
          const branchName = options.branch ?? provider.default_branch;
          if (!branchName)
            return { kind: "unavailable", path, reason: "empty_repository" };
          try {
            pinned = (
              await get(
                "/branches/" + encodeURIComponent(branchName),
                z.object({ commit: z.object({ sha }) }),
              )
            ).commit.sha;
          } catch (error) {
            if (
              !options.branch &&
              error instanceof HttpError &&
              error.status === 404
            ) {
              const branchPage = await get("/branches", branches, {
                per_page: "1",
              });
              if (!branchPage.length)
                return {
                  kind: "unavailable",
                  path,
                  reason: "empty_repository",
                };
            }
            throw error;
          }
        }
        const commit = sha.parse(pinned);
        let root = (await get("/git/commits/" + commit, object)).tree.sha;
        const base = { path, commit_sha: commit };
        const segments = path ? path.split("/") : [];
        for (const [index, segment] of segments.entries()) {
          const content = await get("/git/trees/" + root, tree);
          const entry = content.tree.find((item) => item.path === segment);
          if (!entry) {
            if (content.truncated)
              return { ...base, kind: "unavailable", reason: "unsupported" };
            throw emptyPath();
          }
          root = entry.sha;
          if (entry.mode === "040000") continue;
          if (index !== segments.length - 1) throw emptyPath();
          if (
            !["100644", "100755"].includes(entry.mode) ||
            entry.size === undefined
          )
            return { ...base, kind: "unavailable", reason: "unsupported" };
          if (entry.size > 262144)
            return { ...base, kind: "unavailable", reason: "too_large" };
          const file = await get("/git/blobs/" + root, blob);
          if (file.size > 262144)
            return { ...base, kind: "unavailable", reason: "too_large" };
          const encoded = file.content.replace(/[\r\n]/g, "");
          const bytes = Buffer.from(encoded, "base64");
          if (
            file.size !== entry.size ||
            file.size !== bytes.length ||
            bytes.toString("base64") !== encoded
          )
            return { ...base, kind: "unavailable", reason: "unsupported" };
          try {
            const text = new TextDecoder("utf-8", { fatal: true }).decode(
              bytes,
            );
            if (text.includes("\u0000"))
              return { ...base, kind: "unavailable", reason: "binary" };
            return {
              ...base,
              kind: "text",
              encoding: "utf-8",
              text,
              size_bytes: bytes.length,
            };
          } catch {
            return { ...base, kind: "unavailable", reason: "binary" };
          }
        }
        const content = await get("/git/trees/" + root, tree);
        const limit = options.limit ?? 25;
        const binding = [
          ...this.refBinding(row, actor),
          "tree",
          commit,
          path,
          String(limit),
        ];
        const page = await this.remotePage(
          binding,
          options,
          async (pageNumber) => {
            const items = content.tree
              .flatMap((entry) => {
                const full = path ? path + "/" + entry.path : entry.path;
                if (
                  entry.path.includes("/") ||
                  !filePath.safeParse(full).success
                )
                  return [];
                return [
                  {
                    name: entry.path,
                    path: full,
                    kind:
                      entry.mode === "040000"
                        ? "directory"
                        : ["100644", "100755"].includes(entry.mode)
                          ? "file"
                          : "unsupported",
                    size_bytes: entry.size,
                  },
                ];
              })
              .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
            return {
              items: items.slice((pageNumber - 1) * limit, pageNumber * limit),
              more: items.length > pageNumber * limit,
            };
          },
        );
        return {
          ...base,
          kind: "directory",
          ...page,
          truncated: content.truncated,
          ref_cursor:
            options.ref_cursor ??
            this.seal(
              this.refBinding(row, actor),
              commit + ":" + (Date.now() + 600_000),
            ),
        };
      },
      async (_client, _current, data) => data,
    );
  }
}
