import { z } from "zod";
import { uuid } from "../workspaces/workspaces.schema.ts";

export const conversationType = z.enum(["workspace", "project", "dm"]);
export const channelName = z
  .string()
  .trim()
  .normalize("NFC")
  .refine((value) => {
    const length = [...value].length;
    return (
      length >= 2 &&
      length <= 80 &&
      value.isWellFormed() &&
      !/\p{Cc}/u.test(value)
    );
  });
export const createChannel = z.discriminatedUnion("type", [
  z.strictObject({
    workspace_id: uuid,
    type: z.literal("workspace"),
    name: channelName,
  }),
  z.strictObject({
    workspace_id: uuid,
    project_id: uuid,
    type: z.literal("project"),
    name: channelName,
  }),
]);
export const openDm = z.strictObject({
  workspace_id: uuid,
  recipient_id: uuid,
});
export const pagination = z.strictObject({
  limit: z
    .string()
    .regex(/^[1-9][0-9]{0,2}$/)
    .transform(Number)
    .pipe(z.number().max(100))
    .optional(),
  cursor: z.string().min(1).max(2048).optional(),
});
export const changesQuery = pagination.required({ cursor: true });
export const catalogQuery = pagination
  .extend({
    workspace_id: uuid,
    project_id: uuid.optional(),
    type: conversationType.optional(),
  })
  .refine((value) => !value.project_id || value.type === "project");
export const version = z.number().int().min(1).max(2147483647);
export const deleteQuery = z.strictObject({
  version: z
    .string()
    .regex(/^[1-9][0-9]{0,9}$/)
    .transform(Number)
    .pipe(version),
});
export const snippetLanguage = z.enum([
  "text",
  "javascript",
  "typescript",
  "json",
  "sql",
  "bash",
  "html",
  "css",
]);
const body = z
  .string()
  .transform((value) => value.replace(/\r\n?/g, "\n"))
  .refine(
    (value) =>
      value.isWellFormed() &&
      !/\p{Cc}/u.test(value.replace(/[\n\t]/g, "")) &&
      value.trim().length > 0,
  );
type Content = {
  body: string;
  snippet_language?: z.infer<typeof snippetLanguage> | null | undefined;
};
function normalize<T extends Content>(input: T) {
  return {
    ...input,
    body: input.snippet_language ? input.body : input.body.trim(),
    snippet_language: input.snippet_language ?? null,
  };
}
function bounded(input: Content) {
  return (
    [...input.body].length <= 4000 && Buffer.byteLength(input.body) <= 8192
  );
}
const create = z.strictObject({
  client_message_id: uuid,
  body,
  snippet_language: snippetLanguage.nullable().optional(),
});
const edit = z.strictObject({
  version,
  body,
  snippet_language: snippetLanguage.nullable(),
});
export const sendMessage = create.transform(normalize).refine(bounded);
export const editMessage = edit.transform(normalize).refine(bounded);
export const socketJoin = z.strictObject({ channel_id: uuid });
export const socketLeave = z.strictObject({ subscription_id: uuid });
export const socketSend = create
  .extend({ subscription_id: uuid })
  .transform(normalize)
  .refine(bounded);
export const socketEdit = edit
  .extend({ subscription_id: uuid, message_id: uuid })
  .transform(normalize)
  .refine(bounded);
export const socketDelete = z.strictObject({
  subscription_id: uuid,
  message_id: uuid,
  version,
});
