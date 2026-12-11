import { z } from "zod";
import { api, apiEmpty } from "../../services/api";

const id = z.uuid();
const date = z.iso.datetime({ offset: true });
const page = <T extends z.ZodType>(value: T) =>
  z.object({ items: z.array(value), next_cursor: z.string().nullable() });
const freshness = z.object({
  state: z.enum(["current", "partial", "stale", "unavailable"]),
  as_of: date.nullable(),
});
export const statuses = z.enum([
  "awaiting_review",
  "approved",
  "changes_requested",
  "unknown",
]);
const pr = z.object({
  id,
  repository_id: id,
  number: z.string(),
  title: z.string(),
  state: z.enum(["open", "closed", "merged"]),
  head_ref: z.string(),
  base_ref: z.string(),
  head_sha: z.string(),
  base_sha: z.string(),
  author_github_id: z.string().nullable(),
  provider_created_at: date,
  provider_updated_at: date,
});
const repository = z.object({ id, full_name: z.string() });
const assignment = z.object({
  pull_request_id: id,
  reviewer_id: id,
  assigned_at: date,
  display_name: z.string(),
});
const receipt = z.object({
  id,
  pull_request_id: id,
  operation: z.enum(["review", "comment"]),
  status: z.enum(["pending", "confirmed", "rejected", "outcome_unknown"]),
  created_at: date,
  updated_at: date,
  failure_code: z.string().nullable(),
  revision_observation: z.string().nullable(),
  result: z
    .object({
      provider_id: z.string(),
      actor_github_id: z.string(),
      submitted_at: date,
      confirmed_state: z.string().nullable(),
      commit_sha: z.string().nullable(),
    })
    .nullable(),
});
const file = z.object({
  filename: z.string(),
  previous_filename: z.string().nullable(),
  status: z.string(),
  additions: z.number(),
  deletions: z.number(),
  changes: z.number(),
  patch: z.string().nullable(),
  patch_availability: z.enum(["available", "partial", "omitted"]),
  unavailable_reason: z.string().nullable(),
});
const review = z.object({
  id,
  pull_request_id: id,
  reviewer_github_id: z.string(),
  state: z.string(),
  submitted_at: date,
  commit_sha: z.string().nullable(),
  body: z.string().nullable(),
});
const queue = page(
  z.object({
    pull_request: pr,
    repository,
    assigned_reviewers: z.array(assignment),
    has_more_reviewers: z.boolean(),
    review_status: statuses,
    pending_my_review: z.boolean().nullable(),
    latest_activity_at: date,
    freshness,
  }),
).extend({ freshness });
const history = page(review).extend({
  pull_request: pr,
  repository: repository.extend({ workspace_id: id, project_id: id }),
  assignments: z.array(assignment),
  archived: z.boolean(),
  review_status: z.object({
    state: statuses,
    reviewed_head_sha: z.string().nullable(),
    freshness,
    pending_my_review: z.boolean().nullable(),
  }),
  actions: z.object({
    assign: z.boolean(),
    comment: z.boolean(),
    review: z.boolean(),
    files: z.boolean(),
  }),
  unresolved: z.array(receipt),
});
const files = page(file).extend({
  head_sha: z.string(),
  base_sha: z.string(),
  observed_at: date,
  coverage: z.object({
    state: z.enum(["available", "partial", "unknown"]),
    reason: z.string().nullable(),
  }),
});
export type Receipt = z.infer<typeof receipt>;
export type Detail = z.infer<typeof history>;
export type DiffPage = z.infer<typeof files>;
export type ChangedFile = z.infer<typeof file>;
export type ReviewEvent = "COMMENT" | "APPROVE" | "REQUEST_CHANGES";
export type Intent =
  | { body: string }
  | {
      event: ReviewEvent;
      body?: string;
      expected_head_sha: string;
      expected_base_sha: string;
    };
export function reviewQueuePath(workspace?: string, project?: string) {
  const query = new URLSearchParams();
  if (workspace) query.set("workspace_id", workspace);
  if (project) query.set("project_id", project);
  return "/reviews" + (query.size ? "?" + query : "");
}
const path = (id: string) => "/pulls/" + encodeURIComponent(id);
const withCursor = (path: string, cursor?: string) =>
  path + (cursor ? "?cursor=" + encodeURIComponent(cursor) : "");
export const reviewApi = {
  queue: (params: URLSearchParams, signal: AbortSignal) =>
    api("/reviews?" + params, queue, { signal }),
  detail: (id: string, cursor: string | undefined, signal: AbortSignal) =>
    api(withCursor(path(id) + "/reviews", cursor), history, { signal }),
  files: (id: string, cursor: string | undefined, signal: AbortSignal) =>
    api(withCursor(path(id) + "/files", cursor), files, { signal }),
  assign: (id: string, reviewer_id: string, signal: AbortSignal) =>
    api(path(id) + "/reviewers", assignment, {
      method: "POST",
      body: { reviewer_id },
      signal,
    }),
  remove: (id: string, reviewer: string, signal: AbortSignal) =>
    apiEmpty(path(id) + "/reviewers/" + encodeURIComponent(reviewer), {
      method: "DELETE",
      signal,
    }),
  submit: (
    id: string,
    kind: "review" | "comment",
    key: string,
    body: Intent,
    signal: AbortSignal,
  ) =>
    api(path(id) + (kind === "review" ? "/reviews" : "/comments"), receipt, {
      method: "POST",
      idempotencyKey: key,
      body,
      signal,
    }),
  recover: (id: string, signal: AbortSignal) =>
    api("/review-submissions/" + encodeURIComponent(id), receipt, { signal }),
  link: (signal: AbortSignal) =>
    api(
      "/github/user-link",
      z.object({
        url: z.url().refine((value) => {
          const url = new URL(value);
          return (
            url.origin === "https://github.com" &&
            url.pathname === "/login/oauth/authorize" &&
            !url.username &&
            !url.password
          );
        }),
      }),
      { method: "POST", signal },
    ),
  identity: (signal: AbortSignal) =>
    api(
      "/github/user-link",
      z.object({
        github_user_id: z.string().nullable(),
        expires_at: date.nullable(),
      }),
      { signal },
    ),
  unlink: (signal: AbortSignal) =>
    apiEmpty("/github/user-link", { method: "DELETE", signal }),
};

export const statusLabel: Record<z.infer<typeof statuses>, string> = {
  awaiting_review: "Awaiting review",
  approved: "Approved",
  changes_requested: "Changes requested",
  unknown: "Unknown",
};
