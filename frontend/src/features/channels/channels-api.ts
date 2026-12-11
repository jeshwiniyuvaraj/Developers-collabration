import { z } from "zod";
import { api, apiEmpty } from "../../services/api";
const id = z.uuid();
const instant = z.iso.datetime({ offset: true });
const seq = z.string().regex(/^(?:0|[1-9]\d*)$/);
export const language = z.enum([
  "text",
  "javascript",
  "typescript",
  "json",
  "sql",
  "bash",
  "html",
  "css",
]);
export const writeState = z.enum([
  "active",
  "channel_archived",
  "project_archived",
  "peer_unavailable",
]);
const flags = z.object({ can_send: z.boolean(), can_archive: z.boolean() });
export const channel = z.object({
  id,
  workspace_id: id,
  project_id: id.nullable(),
  type: z.enum(["workspace", "project", "dm"]),
  name: z.string().nullable(),
  peer: z
    .object({ user_id: id, display_name: z.string().nullable() })
    .nullable(),
  created_at: instant,
  archived_at: instant.nullable(),
  write_state: writeState,
  actions: flags,
});
export const message = z.object({
  id,
  channel_id: id,
  author_id: id,
  client_message_id: id.nullable(),
  body: z.string().nullable(),
  snippet_language: language.nullable(),
  created_at: instant,
  edited_at: instant.nullable(),
  deleted_at: instant.nullable(),
  version: z.number().int(),
  created_seq: seq,
  change_seq: seq,
});
const page = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), next_cursor: z.string().nullable() });
const history = page(message).extend({ sync_cursor: z.string().nullable() });
const changes = history.extend({ write_state: writeState, actions: flags });
export type Conversation = z.infer<typeof channel>;
export type Message = z.infer<typeof message>;
export type Content = {
  body: string;
  snippet_language: z.infer<typeof language> | null;
};
const path = (id: string) => "/channels/" + encodeURIComponent(id);
const suffix = (cursor: string | undefined) =>
  cursor ? "?cursor=" + encodeURIComponent(cursor) : "";
export function chatPath(workspace?: string, id?: string) {
  return (
    (id ? path(id) : "/channels") +
    (workspace ? "?workspace_id=" + encodeURIComponent(workspace) : "")
  );
}
export const chatApi = {
  list: (workspace: string, cursor: string | undefined, signal: AbortSignal) =>
    api(
      "/channels?" +
        new URLSearchParams({
          workspace_id: workspace,
          ...(cursor ? { cursor } : {}),
        }),
      page(channel),
      { signal },
    ),
  detail: (id: string, signal: AbortSignal) =>
    api(path(id), channel, { signal }),
  history: (id: string, cursor: string | undefined, signal: AbortSignal) =>
    api(path(id) + "/messages" + suffix(cursor), history, { signal }),
  changes: (id: string, cursor: string, signal: AbortSignal) =>
    api(path(id) + "/messages/changes" + suffix(cursor), changes, { signal }),
  create: (
    workspace_id: string,
    name: string,
    project_id: string | undefined,
    signal: AbortSignal,
  ) =>
    api("/channels", channel, {
      method: "POST",
      body: {
        workspace_id,
        name,
        type: project_id ? "project" : "workspace",
        ...(project_id ? { project_id } : {}),
      },
      signal,
    }),
  open: (workspace_id: string, recipient_id: string, signal: AbortSignal) =>
    api("/channels/direct-messages", channel, {
      method: "POST",
      body: { workspace_id, recipient_id },
      signal,
    }),
  archive: (id: string, signal: AbortSignal) =>
    api(path(id) + "/archive", channel, { method: "POST", signal }),
  send: (
    id: string,
    content: Content & { client_message_id: string },
    signal: AbortSignal,
  ) =>
    api(path(id) + "/messages", message, {
      method: "POST",
      body: content,
      signal,
    }),
  edit: (
    id: string,
    content: Content & { version: number },
    signal: AbortSignal,
  ) =>
    api("/messages/" + encodeURIComponent(id), message, {
      method: "PATCH",
      body: content,
      signal,
    }),
  remove: (id: string, version: number, signal: AbortSignal) =>
    apiEmpty("/messages/" + encodeURIComponent(id) + "?version=" + version, {
      method: "DELETE",
      signal,
    }),
};
export function channelLabel(value: Conversation) {
  return value.name ?? value.peer?.display_name ?? "Unavailable participant";
}
