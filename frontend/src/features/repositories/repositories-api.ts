import { z } from "zod";
import { api } from "../../services/api";

const id = z.uuid();
const date = z.iso.datetime().nullable();
const externalId = z.string().regex(/^[1-9][0-9]*$/);
const freshness = z.object({
  sync_status: z.enum([
    "pending",
    "syncing",
    "synced",
    "failed",
    "stale",
    "access_revoked",
  ]),
  coverage: z.enum(["pending", "partial", "bounded"]),
  access_status: z.enum(["allowed", "hold", "revoked", "unverified"]),
  last_attempted_at: date,
  last_successful_sync_at: date,
  last_verified_at: date,
  retry_at: date,
});
const repository = z.object({
  id,
  workspace_id: id,
  project_id: id,
  full_name: z.string().nullable(),
  default_branch: z.string().nullable(),
  visibility: z.string().nullable(),
  archive_state: z.enum(["active", "archived"]),
  freshness,
});
const page = <T extends z.ZodType>(schema: T) =>
  z.object({ items: z.array(schema), next_cursor: z.string().nullable() });
const installation = z.object({
  id,
  account_login: z.string(),
  access_status: z.string(),
});
const candidate = z.object({
  github_repo_id: externalId,
  full_name: z.string(),
  visibility: z.string(),
});
const branch = z.object({
  name: z.string(),
  head_sha: z.string(),
  is_default: z.boolean(),
  ref_cursor: z.string(),
});
const preview = z.discriminatedUnion("kind", [
  page(
    z.object({
      name: z.string(),
      path: z.string(),
      kind: z.enum(["directory", "file", "unsupported"]),
    }),
  ).extend({
    kind: z.literal("directory"),
    path: z.string(),
    commit_sha: z.string(),
    ref_cursor: z.string(),
    truncated: z.boolean(),
  }),
  z.object({
    kind: z.literal("text"),
    path: z.string(),
    commit_sha: z.string(),
    text: z.string(),
    size_bytes: z.number(),
  }),
  z.object({
    kind: z.literal("unavailable"),
    path: z.string(),
    reason: z.enum(["empty_repository", "binary", "too_large", "unsupported"]),
  }),
]);
const commit = z.object({
  sha: z.string(),
  message: z.string(),
  committed_at: z.iso.datetime(),
  author_github_id: externalId.nullable(),
});
const pull = z.object({
  id,
  number: externalId,
  title: z.string(),
  state: z.enum(["open", "closed", "merged"]),
  provider_created_at: z.iso.datetime(),
});

export type Repo = z.infer<typeof repository>;
export type Branch = z.infer<typeof branch>;
export type RepoScope = { workspace_id: string; project_id: string };
export function withQuery(
  path: string,
  fields: Record<string, string | undefined>,
) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(fields))
    if (value) params.set(key, value);
  return params.size ? path + "?" + params.toString() : path;
}
export const repoPath = (workspace?: string, project?: string, repo?: string) =>
  withQuery(
    repo ? "/repositories/" + encodeURIComponent(repo) : "/repositories",
    { workspace_id: workspace, project_id: project },
  );
const itemPath = (value: string) =>
  "/repositories/" + encodeURIComponent(value);

export const repoApi = {
  list: (scope: RepoScope, cursor: string | undefined, signal: AbortSignal) =>
    api(
      withQuery("/repositories", { ...scope, cursor }),
      page(repository).extend({
        can_link: z.boolean(),
        configured: z.boolean(),
        can_connect: z.boolean(),
      }),
      { signal },
    ),
  detail: (value: string, signal: AbortSignal) =>
    api(itemPath(value), repository, { signal }),
  installs: (
    scope: RepoScope,
    cursor: string | undefined,
    signal: AbortSignal,
  ) =>
    api(
      withQuery("/github/installations", { ...scope, cursor }),
      page(installation),
      { signal },
    ),
  candidates: (
    scope: RepoScope,
    install: string,
    cursor: string | undefined,
    signal: AbortSignal,
  ) =>
    api(
      withQuery(
        "/github/installations/" +
          encodeURIComponent(install) +
          "/repositories",
        { ...scope, cursor },
      ),
      page(candidate),
      { signal },
    ),
  connect: (
    scope: RepoScope,
    mode: "install" | "authorize",
    signal: AbortSignal,
  ) =>
    api(
      withQuery("/github/connect", { ...scope, mode }),
      z.object({
        authorization_url: z.url().refine((value) => {
          const url = new URL(value);
          return (
            url.origin === "https://github.com" &&
            !url.username &&
            !url.password &&
            (url.pathname === "/login/oauth/authorize" ||
              /^\/apps\/[a-z0-9-]+\/installations\/new$/.test(url.pathname))
          );
        }),
      }),
      { csrfProtectedRead: true, signal },
    ),
  link: (
    scope: RepoScope,
    installation_id: string,
    github_repo_id: string,
    signal: AbortSignal,
  ) =>
    api("/repositories", repository, {
      method: "POST",
      body: { ...scope, installation_id, github_repo_id },
      signal,
    }),
  branches: (repo: string, cursor: string | undefined, signal: AbortSignal) =>
    api(withQuery(itemPath(repo) + "/branches", { cursor }), page(branch), {
      signal,
    }),
  files: (
    repo: string,
    fields: Record<string, string | undefined>,
    signal: AbortSignal,
  ) => api(withQuery(itemPath(repo) + "/files", fields), preview, { signal }),
  commits: (repo: string, cursor: string | undefined, signal: AbortSignal) =>
    api(
      withQuery(itemPath(repo) + "/commits", { cursor }),
      page(commit).extend({ freshness }),
      { signal },
    ),
  pulls: (
    repo: string,
    state: string | undefined,
    cursor: string | undefined,
    signal: AbortSignal,
  ) =>
    api(
      withQuery(itemPath(repo) + "/pulls", { state, cursor }),
      page(pull).extend({ freshness }),
      { signal },
    ),
};
