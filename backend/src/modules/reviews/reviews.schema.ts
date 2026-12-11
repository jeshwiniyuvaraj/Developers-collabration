import { z } from "zod";
import {
  providerNumber,
  sha,
} from "../../integrations/github/github.schema.ts";
import { uuid } from "../workspaces/workspaces.schema.ts";

export const reviewStatus = z.enum([
  "awaiting_review",
  "approved",
  "changes_requested",
  "unknown",
]);
export const page = z.strictObject({
  limit: z
    .string()
    .regex(/^[1-9][0-9]{0,2}$/)
    .transform(Number)
    .pipe(z.number().max(100))
    .optional(),
  cursor: z.string().min(1).max(2048).optional(),
});
export const queueQuery = page.extend({
  workspace_id: uuid,
  project_id: uuid,
  repository_id: uuid.optional(),
  q: z
    .string()
    .trim()
    .max(100)
    .refine((s) => !s.includes("\0"))
    .transform((s) => s || undefined)
    .optional(),
  state: z.enum(["open", "closed", "merged", "all"]).default("open"),
  review_status: reviewStatus.optional(),
  assigned_to_me: z
    .enum(["true", "false"])
    .transform((s) => s === "true")
    .optional(),
});
export type QueueQuery = z.infer<typeof queueQuery>;
export const assignmentBody = z.strictObject({ reviewer_id: uuid });
const reviewBodyText = z
  .string()
  .transform((s) => s.replace(/\r\n?/g, "\n"))
  .refine(
    (s) =>
      s.isWellFormed() &&
      !s.includes("\0") &&
      s.trim().length > 0 &&
      Buffer.byteLength(s) <= 16384,
  );
const revision = z.string().toLowerCase().pipe(sha);
export const reviewBody = z
  .strictObject({
    event: z.enum(["COMMENT", "APPROVE", "REQUEST_CHANGES"]),
    body: reviewBodyText.optional(),
    expected_head_sha: revision,
    expected_base_sha: revision,
  })
  .refine((value) => value.event === "APPROVE" || value.body !== undefined);
export const commentBody = z.strictObject({ body: reviewBodyText });
export type Intent =
  | ({ operation: "review" } & z.infer<typeof reviewBody>)
  | ({ operation: "comment" } & z.infer<typeof commentBody>);
export const submittedState = z.enum([
  "COMMENTED",
  "APPROVED",
  "CHANGES_REQUESTED",
]);
export const providerReview = z.object({
  id: providerNumber,
  user: z.object({ id: providerNumber }).nullish(),
  state: z.enum([
    "COMMENTED",
    "APPROVED",
    "CHANGES_REQUESTED",
    "DISMISSED",
    "PENDING",
  ]),
  submitted_at: z.iso.datetime({ offset: true }).nullish(),
  commit_id: sha.nullish(),
  body: z.string().nullish(),
});
export type ProviderReview = z.infer<typeof providerReview>;
export const providerComment = z.object({
  id: providerNumber,
  user: z.object({ id: providerNumber }),
  created_at: z.iso.datetime({ offset: true }),
  issue_url: z.string().max(2048),
});
const fileCount = z.number().int().min(0).max(2147483647);
const path = z
  .string()
  .min(1)
  .max(4096)
  .refine((s) => !s.includes("\0"));
export const providerFiles = z
  .array(
    z.object({
      filename: path,
      previous_filename: path.optional(),
      status: z.string().max(50),
      additions: fileCount,
      deletions: fileCount,
      changes: fileCount,
      patch: z.string().optional(),
    }),
  )
  .max(100);
