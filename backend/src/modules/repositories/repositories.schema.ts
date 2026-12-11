import { z } from "zod";
import {
  branch,
  providerId,
  sha,
} from "../../integrations/github/github.schema.ts";
import { isOpaque } from "../auth/auth.crypto.ts";
import { uuid } from "../workspaces/workspaces.schema.ts";

const scope = { workspace_id: uuid, project_id: uuid };
const cursor = z.string().min(1).max(2048);
export const pagination = {
  limit: z
    .string()
    .regex(/^(?:[1-9][0-9]?|100)$/)
    .transform(Number)
    .optional(),
  cursor: cursor.optional(),
};
export const projectQuery = z.strictObject({ ...scope, ...pagination });
export const installId = z.strictObject({ id: uuid });
export const pageQuery = z.strictObject(pagination);
export const linkBody = z.strictObject({
  ...scope,
  installation_id: uuid,
  github_repo_id: providerId,
});
export const connectQuery = z.strictObject({
  ...scope,
  project_id: uuid.optional(),
  mode: z.enum(["install", "authorize"]),
});
const state = z.string().refine(isOpaque);
export const callbackQuery = z.union([
  z.strictObject({
    state,
    installation_id: providerId,
    setup_action: z.enum(["install", "request", "update"]),
  }),
  z.strictObject({ state, code: z.string().regex(/^[!-~]{1,1024}$/) }),
  z.strictObject({
    state,
    error: z.string().regex(/^[a-z_]{1,64}$/),
    error_description: z.string().max(1024).optional(),
    error_uri: z.string().max(2048).optional(),
  }),
]);
export const prQuery = z.strictObject({
  ...pagination,
  state: z.enum(["open", "closed", "merged"]).optional(),
});
export const filePath = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (value) =>
      Buffer.byteLength(value) <= 1024 &&
      !value.includes("\\") &&
      !/%(?:2e|2f|5c|25)/i.test(value) &&
      ![...value].some(
        (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
      ) &&
      value.split("/").length <= 64 &&
      value.split("/").every((part) => part && part !== "." && part !== ".."),
  );
export const fileQuery = z
  .strictObject({
    ...pagination,
    path: filePath.optional(),
    branch: branch.optional(),
    commit_sha: z.string().toLowerCase().pipe(sha).optional(),
    ref_cursor: cursor.optional(),
  })
  .refine(
    (value) =>
      !(value.branch && value.commit_sha) &&
      Boolean(value.commit_sha) === Boolean(value.ref_cursor),
  );
